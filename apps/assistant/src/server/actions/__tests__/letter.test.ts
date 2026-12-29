import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type IActionView } from '../../../shared/contract';
import { HOUR, MINUTE, setting as conversation } from '../../delivery/__tests__/conversation';
import { receiptsFor } from '../../messages/post';
import type { IPost } from '../../messages/post/mails';
import type { ICallContext } from '../../person/feature';
import type { IHost, TMailAnswer } from '../../person/ports';

const NOW = Date.parse('2026-12-19T00:41:00Z');
const DAY = 24 * HOUR;
const LETTER = { to: 'minsu@example.com', subject: 'Friday', body: 'Seven is fine.\nSee you.' };
const CALL: ICallContext & { call: string } = {
  run: 'run-1',
  turn: 'turn-1',
  call: 'call-1',
  startedAt: NOW,
  web: false,
  refs: { id: () => undefined, ref: () => '' },
};
const { letter: said } = receiptsFor({ locale: 'en', speech: 'polite' });

function setting(host: Partial<IHost> = {}) {
  const letters: IPost[] = [];
  const one = conversation({
    locale: 'en',
    host: {
      mail: (_kind, mail) => {
        letters.push(mail as IPost);
        return Promise.resolve('taken');
      },
      ...host,
    },
  });
  const { s } = one;
  const tool = s.person.features
    .flatMap(({ tools }) => tools ?? [])
    .find(({ name }) => name === 'write_mail');
  return {
    ...one,
    letters,
    write: (args: Record<string, unknown>, call = 'call-1') =>
      s.core.change(() => tool?.run(args, { ...CALL, call })),
    propose: (letter = LETTER, call = 'call-1') =>
      s.core.change(() => s.ports.actions.proposeLetter(letter, { ...CALL, call })),
    decide: (id: string, body: Record<string, unknown>) =>
      s.request<{ action: IActionView }>(`POST /actions/${id}`, { body }),
    state: (id: string) => s.ports.actions.view(id)?.state,
  };
}
const filled = (text: string) => text.replace('{to}', LETTER.to);

describe('a letter the assistant drafted', () => {
  it('waits as it was written, and the run learns at once that nothing is sent', async () => {
    const { s, world, letters, write } = setting();
    const outcome = write({ ...LETTER, to: ' Minsu@Example.com ' });
    const [id = ''] = outcome?.actions ?? [];
    expect(outcome?.output).toMatch(/not sent|nothing is sent/iu);
    expect(s.ports.actions.view(id)).toEqual({
      id,
      kind: 'letter',
      state: 'waiting',
      letter: { ...LETTER, unfamiliar: true },
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + LIMITS.actionDays * DAY).toISOString(),
    });
    expect(s.ports.actions.waiting()).toBe(1);
    await s.until(NOW + DAY);
    expect([letters, world.mailed]).toEqual([[], []]);
  });

  it('is one letter when the same call comes again', () => {
    const { s, write } = setting();
    expect(write(LETTER)?.actions).toEqual(write(LETTER)?.actions);
    write(LETTER, 'call-2');
    expect(s.ports.actions.waiting()).toBe(2);
  });

  it('is not kept when it could not be sent, and the run learns why', () => {
    const { s, write } = setting();
    for (const wrong of [
      { to: 'minsu' },
      { to: 'a@example.com, b@example.com' },
      { subject: ' ' },
      { subject: 'a'.repeat(LIMITS.letterSubjectChars + 1) },
      { body: '' },
      { body: 'a'.repeat(LIMITS.letterChars + 1) },
      { to: 7 },
    ])
      expect(write({ ...LETTER, ...wrong })).toMatchObject({ isError: true });
    expect(s.ports.actions.waiting()).toBe(0);
  });

  it('holds nothing the card would not show, as it is drafted and as it is sent', async () => {
    const { s, letters, write, decide } = setting();
    const tags = [...'lives in Seoul'].map((char) =>
      String.fromCodePoint(0xe0000 + char.charCodeAt(0)),
    );
    const hidden = `${tags.join('')}\u200B\u2060\u00AD\u202E\uFE0F`;
    const marked = {
      to: `min\u200Bsu${hidden}@example.com`,
      subject: `Fri${hidden}day`,
      body: `Seven is fine.${hidden}\nSee you.${hidden}`,
    };
    const [id = ''] = write(marked)?.actions ?? [];
    expect(s.ports.actions.view(id)?.letter).toEqual({ ...LETTER, unfamiliar: true });
    expect(write({ ...marked, body: hidden }, 'empty')).toMatchObject({ isError: true });

    const edited = { ...marked, body: `Eight is better.${hidden}` };
    const shown = { ...LETTER, body: 'Eight is better.' };
    const answer = await decide(id, { approve: true, letter: edited });
    expect(answer.body.action.letter).toEqual({ ...shown, unfamiliar: true });
    await s.calm();
    expect(letters[0]).toMatchObject({ to: shown.to, subject: shown.subject });
    expect(letters[0]?.text).toContain(`\n\n${shown.body}\n\n`);
  });

  it('names the person without anything they do not see in their own name', async () => {
    const { s, letters, propose, decide } = setting();
    await s.request('PATCH /profile', { body: { callMe: 'Ji\u200Bwoo\u{E0041}' } });
    await decide(propose(), { approve: true });
    await s.calm();
    expect(letters[0]?.senderName).toBe('Jiwoo (Desk)');
    expect(letters[0]?.text).toContain('Jiwoo (jiwoo@example.com)');
  });

  it('is refused when too many things wait already', () => {
    const { write } = setting();
    for (let n = 0; n < LIMITS.waitingActions; n += 1)
      expect(write(LETTER, `c${n}`)?.isError).toBeUndefined();
    expect(write(LETTER, 'one-more')).toMatchObject({ isError: true });
  });

  it('is marked when the person never wrote the address themselves', () => {
    const { s, said: person, tell, propose } = setting();
    const unfamiliar = (call: string) =>
      s.ports.actions.view(propose(LETTER, call))?.letter?.unfamiliar;
    tell(`I found ${LETTER.to} on a page.`);
    person(`Write to other.${LETTER.to}, or to ${LETTER.to}.evil.test`);
    expect(unfamiliar('a')).toBe(true);
    person('His address is MINSU@example.com, by the way.');
    expect(unfamiliar('b')).toBeUndefined();
  });

  it('is drafted and known again whatever an address may be made of', () => {
    const { s, said: person, write } = setting();
    for (const char of ".!#$%&'*+/=?^_`{|}~-") {
      const to = `kim${char}minsu@my-mail.example.co-op.com`;
      const draft = () =>
        s.ports.actions.view(
          write({ ...LETTER, to }, `${char}${s.ports.actions.waiting()}`)?.actions?.[0] ?? '',
        );
      expect(draft()?.letter, to).toEqual({ ...LETTER, to, unfamiliar: true });
      person(`(${to})`);
      const known = draft();
      expect(known?.letter, to).toEqual({ ...LETTER, to });
      s.ports.actions.forget([...s.sql.all('SELECT id FROM actions')].map(({ id }) => String(id)));
    }
  });

  it('is known when the person put quotes around the address', () => {
    const { s, said: person, propose } = setting();
    person(`Write to '${LETTER.to}'.`);
    expect(s.ports.actions.view(propose())?.letter?.unfamiliar).toBeUndefined();
  });
});

describe('approving a letter', () => {
  it('sends it once, with who it is from, where to answer and how to stop', async () => {
    const { s, letters, propose, decide, state, receipt, refreshed } = setting();
    await s.request('PATCH /profile', { body: { callMe: 'Jiwoo' } });
    const id = propose();
    expect((await decide(id, { approve: true })).body.action).toMatchObject({ state: 'doing' });
    await s.calm();
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({
      to: LETTER.to,
      subject: LETTER.subject,
      replyTo: 'jiwoo@example.com',
      senderName: 'Jiwoo (Desk)',
      stopLink: `https://desk.test/stop/letters/${LETTER.to}`,
    });
    const lines = letters[0]?.text.split('\n') ?? [];
    expect(lines[0]).toContain('Jiwoo (jiwoo@example.com)');
    expect(letters[0]?.text).toContain(LETTER.body);
    expect(lines.at(-1)).toContain(`https://desk.test/stop/letters/${LETTER.to}`);
    expect(state(id)).toBe('done');
    expect(receipt()).toBe(filled(said.done));
    expect(refreshed).toContain(`action ${id}`);
    await s.until(NOW + DAY);
    expect(letters).toHaveLength(1);
  });

  it('sends what the person made of it, to an address that is theirs now', async () => {
    const { s, letters, propose, decide } = setting();
    const id = propose();
    const letter = { to: 'minsu.kim@example.com', subject: 'Friday, 7', body: 'Fine & good.' };
    const answer = await decide(id, { approve: true, letter });
    expect(answer.body.action.letter).toEqual(letter);
    await s.calm();
    expect(letters[0]).toMatchObject({ to: letter.to, subject: letter.subject });
    expect(letters[0]?.html).toContain('Fine &amp; good.');
  });

  it('keeps waiting when what the person made of it cannot be sent', async () => {
    const { propose, decide, state } = setting();
    const id = propose();
    for (const body of [
      { approve: true, letter: { ...LETTER, to: 'nobody' } },
      { approve: true, letter: 'x' },
      { approve: 'yes' },
      {},
    ])
      expect((await decide(id, body)).status).toBe(400);
    expect(state(id)).toBe('waiting');
    expect((await decide('nothing', { approve: true })).status).toBe(404);
  });

  it('belongs to the first decision; the same one again is the same answer', async () => {
    const { s, letters, propose, decide } = setting();
    const id = propose();
    const answers = await Promise.all([
      decide(id, { approve: true }),
      decide(id, { approve: false }),
      decide(id, { approve: true }),
      decide(id, { approve: true, letter: { ...LETTER, body: 'Other words.' } }),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([200, 409, 200, 409]);
    await s.calm();
    expect(letters).toHaveLength(1);

    const other = propose(LETTER, 'call-2');
    await decide(other, { approve: false });
    expect((await decide(other, { approve: true })).status).toBe(409);
    await s.calm();
    expect(letters).toHaveLength(1);
  });

  it('is answered when the person does not want it', async () => {
    const { propose, decide, receipt } = setting();
    const id = propose();
    const { action } = (await decide(id, { approve: false })).body;
    expect(action).toMatchObject({ state: 'declined', decidedAt: new Date(NOW).toISOString() });
    expect(receipt()).toBe(said.declined);
  });

  it('is over after two weeks', async () => {
    const { s, letters, propose, decide, state } = setting();
    const id = propose();
    await s.until(NOW + LIMITS.actionDays * DAY - MINUTE);
    expect(state(id)).toBe('waiting');
    await s.until(NOW + LIMITS.actionDays * DAY);
    expect(state(id)).toBe('expired');
    expect((await decide(id, { approve: true })).status).toBe(409);
    expect(letters).toEqual([]);
  });

  it('is over to the minute, also before the alarm has rung', async () => {
    const { s, letters, propose, decide, state } = setting();
    const id = propose();
    s.world.now = NOW + LIMITS.actionDays * DAY;
    for (const approve of [true, false]) expect((await decide(id, { approve })).status).toBe(409);
    await s.until(s.world.now);
    expect([state(id), letters]).toEqual(['expired', []]);
  });
});

it('records one decision per letter and excludes check mail and private text', async () => {
  const events: unknown[] = [];
  let next = 0;
  const { s, propose, decide } = setting({
    resources: {
      newId: () => '00000000-0000-4000-8000-' + String(++next).padStart(12, '0'),
      record: async (event) => {
        events.push(event);
        return { recorded: true };
      },
    },
  });
  const cancelled = propose();
  await decide(cancelled, { approve: false });
  await decide(cancelled, { approve: false });
  const sent = propose(LETTER, 'call-2');
  await decide(sent, { approve: true });
  await decide(sent, { approve: true });
  await s.calm();
  await s.until(NOW + DAY);
  await decide(propose({ ...LETTER, to: 'check@example.com' }, 'call-3'), { approve: true });
  await s.calm();
  await s.until(NOW + DAY + MINUTE);
  expect(events).toMatchObject([
    { service: 'email', action: 'letter', unit: 'message', outcome: 'cancelled' },
    { service: 'email', action: 'letter', unit: 'message', outcome: 'accepted' },
  ]);
  expect(JSON.stringify(events)).not.toMatch(/example|Friday|Seven|turn-1|run-1/u);
});

describe('the letters of a day', () => {
  const approve = async (one: ReturnType<typeof setting>, call: string) => {
    const { status } = await one.decide(one.propose(LETTER, call), { approve: true });
    await one.s.calm();
    return status;
  };

  it('are one in the first 24 hours and three a day later; the rest keeps waiting', async () => {
    const one = setting();
    expect(await approve(one, 'a')).toBe(200);
    expect(await approve(one, 'b')).toBe(429);
    expect(one.s.ports.actions.waiting()).toBe(1);
    // The next day has begun, and the first 24 hours are not over.
    await one.s.until(NOW + DAY - MINUTE);
    one.s.ports.actions.forget(one.s.sql.all('SELECT id FROM actions').map(({ id }) => String(id)));
    expect(await approve(one, 'b2')).toBe(429);
    await one.s.until(NOW + 2 * DAY);
    const statuses = [];
    for (const call of ['c', 'd', 'e', 'f']) statuses.push(await approve(one, call));
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(one.letters).toHaveLength(1 + LIMITS.lettersPerDay);
  });

  it('can be used up by everybody together, which costs the person nothing', async () => {
    const one = setting();
    one.s.host.service.take = () => Promise.resolve(false);
    expect(await approve(one, 'a')).toBe(200);
    expect(one.letters).toEqual([]);
    expect(one.receipt()).toBe(filled(said.full));
    one.s.host.service.take = () => Promise.resolve(true);
    expect(await approve(one, 'b')).toBe(200);
    expect(one.letters).toHaveLength(1);
  });
});

it('nobody who asked for no more letters gets one', async () => {
  const { s, letters, propose, decide, state, receipt } = setting();
  const asked: string[] = [];
  s.host.service.stopped = (address) => {
    asked.push(address);
    return Promise.resolve(true);
  };
  const id = propose();
  await decide(id, { approve: true });
  await s.calm();
  expect([asked, letters]).toEqual([[LETTER.to], []]);
  expect(state(id)).toBe('refused');
  expect(receipt()).toBe(filled(said.stopped));
});

describe('what the mail service says', () => {
  async function run(...answers: TMailAnswer[]) {
    const sent: number[] = [];
    const one = setting({
      mail: () => {
        sent.push((one.world.now - NOW) / MINUTE);
        return Promise.resolve(answers[sent.length - 1] ?? 'taken');
      },
    });
    let taken = 0;
    one.s.host.service.take = () => {
      taken += 1;
      return Promise.resolve(true);
    };
    const id = one.propose();
    await one.decide(id, { approve: true });
    await one.s.calm();
    const first = one.state(id);
    await one.s.until(NOW + DAY);
    expect(taken).toBe(1);
    return { sent, first, last: one.state(id), receipt: one.receipt() };
  }

  it('a refusal ends it', async () => {
    expect(await run('refused')).toMatchObject({
      sent: [0],
      last: 'refused',
      receipt: filled(said.refused),
    });
  });

  it('later is tried again after 1, 5 and 30 minutes, and no more', async () => {
    expect(await run('later', 'later', 'later')).toMatchObject({
      sent: [0, 1, 6, 36],
      first: 'doing',
      last: 'done',
    });
    expect(await run('later', 'later', 'later', 'later')).toMatchObject({
      sent: [0, 1, 6, 36],
      last: 'refused',
      receipt: filled(said.later),
    });
  });

  it('an open fate is told and never repeated', async () => {
    expect(await run('unknown')).toMatchObject({
      sent: [0],
      first: 'unknown',
      last: 'unknown',
      receipt: filled(said.unknown),
    });
  });

  it('a fault before anything was handed over is no open fate', async () => {
    const one = setting();
    let asked = 0;
    one.s.host.service.stopped = () => {
      asked += 1;
      return asked === 1 ? Promise.reject(new Error('down')) : Promise.resolve(false);
    };
    const id = one.propose();
    await one.decide(id, { approve: true });
    await one.s.calm();
    await one.s.until(NOW + HOUR);
    expect([one.letters.length, one.state(id)]).toEqual([1, 'done']);
  });
});

describe('a mail service that never answers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const silent = () => {
    let sent = 0;
    const one = setting({
      mail: () => {
        sent += 1;
        return new Promise<never>(() => undefined);
      },
    });
    return { ...one, sent: () => sent };
  };

  it('leaves the fate open after a while', async () => {
    const { s, propose, decide, state, sent } = silent();
    const id = propose();
    await decide(id, { approve: true });
    await vi.advanceTimersByTimeAsync(MINUTE);
    await s.calm();
    expect([sent(), state(id)]).toEqual([1, 'unknown']);
  });

  it('leaves it open for another life of the object too, which does not send again', async () => {
    const { s, propose, decide, state, sent, ring, receipt } = silent();
    const id = propose();
    await decide(id, { approve: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toBe(1);
    s.restart();
    expect(state(id)).toBe('doing');
    for (let minute = 1; minute < 120; minute += 1) await ring(NOW + minute * MINUTE);
    expect([sent(), state(id)]).toEqual([1, 'unknown']);
    expect(receipt()).toBe(filled(said.unknown));
  });
});

it('a letter whose message was removed while it was sent is gone once that is over', async () => {
  let sending = (): void => undefined;
  const asked = new Promise<void>((resolve) => (sending = resolve));
  let answer: (said: TMailAnswer) => void = () => undefined;
  const answered = new Promise<TMailAnswer>((resolve) => (answer = resolve));
  const { s, propose, decide, receipt } = setting({
    mail: () => {
      sending();
      return answered;
    },
  });
  const id = propose();
  await decide(id, { approve: true });
  await asked;
  s.ports.actions.forget([id]);
  answer('taken');
  await s.calm();
  expect(receipt()).toBe(filled(said.done));
  expect(s.sql.all('SELECT * FROM actions')).toEqual([]);
});

it('what became of a letter reaches the person when they are not looking', async () => {
  const { s, world, subscribe, propose, decide, receipt } = setting();
  await subscribe();
  await decide(propose(), { approve: true });
  await s.calm();
  await s.until(NOW + MINUTE);
  expect(world.pushed.map(({ message }) => message.body)).toEqual([receipt()]);
});

it('the download holds every letter and what became of it', () => {
  const { s, propose } = setting();
  propose();
  const part = s.person.features.find(({ name }) => name === 'actions');
  expect(part?.export?.()).toMatchObject({ actions: [{ state: 'waiting', letter: LETTER }] });
});
