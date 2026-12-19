/** Memory with the conversation, the turns and the agent's tools as they are: only the platform is scripted. */
import { describe, expect, it } from 'vitest';

import type { IItem, IMemoryView } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import korean from './__fixtures__/korean.json';

const { whole } = korean;
type TPlan = ReturnType<ReturnType<typeof stage>['platform']['state']['script']>;
interface IRequest {
  instructions: string;
  input: string;
  history?: { role: string; content: string }[];
}
interface IRun {
  request: IRequest;
  /** What the tools of this run gave back. */
  outputs: () => string;
}

const call = (name: string, args: Record<string, unknown>, output: string): TPlan => [
  { calls: [{ name, arguments: args }] },
  { output },
];

function talking() {
  const s = stage();
  const runs: IRun[] = [];
  let web = false;
  // Runs are deleted as soon as they ended, so each is kept here when it comes in.
  const keep = s.platform.runs.set.bind(s.platform.runs);
  s.platform.runs.set = (id, run) => {
    runs.push({
      request: run.request as unknown as IRequest,
      outputs: () => JSON.stringify(run.answered),
    });
    const sources = [{ title: 'A page', url: 'https://example.test/page' }];
    if (web)
      run.steps.push({ type: 'tool_result', id: 'w', name: 'web_search', output: '', sources });
    return keep(id, run);
  };
  let said = 0;
  return {
    s,
    runs,
    post: (text: string) =>
      s.request('POST /messages', {
        body: { id: `message-${(said += 1)}`, text, at: new Date(s.world.now).toISOString() },
      }),
    /** Says it and gives the run that answered. */
    async say(text: string, plan: TPlan, readsWeb = false): Promise<IRun> {
      s.platform.state.script = () => plan;
      web = readsWeb;
      expect((await this.post(text)).status).toBe(200);
      await s.calm();
      await s.until(s.world.now + 60_000);
      const run = runs.at(-1);
      if (!run || run.request.input !== text) throw new Error('not answered');
      return run;
    },
    memories: async () =>
      (await s.request<{ memories: IMemoryView[] }>('GET /memories')).body.memories,
    items: async () =>
      (
        await s.request<{ items: IItem[] }>('GET /changes', {
          query: { after: '0', wait: '0', looking: '1' },
        })
      ).body.items,
  };
}
const holds = (text: string): string[] => whole.about.filter((word) => text.includes(word));

describe('a memory from being told to being forgotten', () => {
  it('is used, corrected and found, and once forgotten reaches no later run', async () => {
    const t = talking();
    await t.say(whole.told, call('remember', { text: whole.kept, about: 'me' }, 'OK.'));
    expect(await t.memories()).toMatchObject([{ text: whole.kept, from: 'talk', words: true }]);

    const using = await t.say(whole.asks, [{ output: whole.answer }]);
    expect(using.request.instructions).toContain(`m1: ${JSON.stringify(whole.kept)}`);
    const answer = (await t.items()).at(-1);
    expect(answer).toMatchObject({ used: [{ text: whole.kept }] });
    expect(answer?.text).not.toContain('[');

    const fix = { text: whole.corrected, about: 'me', replaces: 'm1' };
    await t.say(whole.corrects, call('remember', fix, whole.changed));
    expect(await t.memories()).toMatchObject([{ text: whole.corrected }]);

    const asking = await t.say(
      whole.particles,
      call('recall', { query: whole.query }, whole.found),
    );
    expect(asking.request.history?.map(({ content }) => content).join()).toContain(whole.corrects);
    expect(asking.outputs()).toContain(whole.corrected);

    const before = (await t.items()).map(({ text }) => text);
    const forgetting = await t.say(whole.forgets, call('forget', { refs: ['m1'] }, whole.gone));
    expect(forgetting.request.instructions).toContain(whole.corrected);
    expect(await t.memories()).toEqual([]);

    const next = await t.say(whole.other, [{ output: whole.weather }]);
    expect(holds(JSON.stringify(next.request))).toEqual([]);
    expect(next.request.history?.map(({ content }) => content).join()).not.toContain(whole.found);
    const searched = await t.say(whole.last, call('recall', { query: whole.about.join(' ') }, '.'));
    expect(holds(searched.outputs())).toEqual([]);
    expect(searched.request.history?.map(({ content }) => content).join()).toContain(whole.weather);
    // The person still sees all of it.
    expect((await t.items()).map(({ text }) => text)).toEqual(expect.arrayContaining(before));
  });

  it('leaves nothing with a run that was only waiting for the platform', async () => {
    const t = talking();
    await t.say(whole.told, call('remember', { text: whole.kept, about: 'me' }, 'OK.'));
    t.s.platform.state.down = true;
    await t.post(whole.other);
    await t.s.calm();
    const [memory] = await t.memories();
    t.s.world.now += 1_000;
    await t.s.request(`DELETE /memories/${memory?.id}`, { query: { words: '1' } });
    t.s.platform.state.down = false;
    await t.s.until(t.s.world.now + 10 * 60_000);
    expect(t.runs.at(-1)?.request.input).toBe(whole.other);
    expect(holds(JSON.stringify(t.runs.at(-1)?.request))).toEqual([]);
    expect(holds(JSON.stringify(await t.items()))).toEqual([]);
  });
});

describe('what was said one turn before it was kept or deleted', () => {
  const { health, forgetting, web, unspoken } = whole;
  /** Deletes the one memory on its page, and gives what a later run and its search still know. */
  async function afterDeleting(t: ReturnType<typeof talking>, query: string): Promise<string> {
    const [memory] = await t.memories();
    const preview = await t.s.request<{ items: IItem[] }>(`GET /memories/${memory?.id}/words`);
    expect(preview.body.items.filter(({ who }) => who === 'person')).toHaveLength(2);
    await t.s.request(`DELETE /memories/${memory?.id}`);
    const next = await t.say(whole.other, call('recall', { query }, whole.weather));
    return JSON.stringify(next.request) + next.outputs();
  }
  const remember = (text: string, asked?: true) => ({ text, about: 'me', ...(asked && { asked }) });

  it('goes with a fact that was first refused, then allowed', async () => {
    const t = talking();
    await t.say(health.told, call('remember', remember(health.kept), health.asks));
    expect(await t.memories()).toEqual([]);
    await t.say(health.yes, call('remember', remember(health.kept, true), 'OK.'));
    expect(await afterDeleting(t, health.word)).not.toContain(health.told);
  });

  it('goes with one that shares no word with it, when it was refused there', async () => {
    const t = talking();
    await t.say(unspoken.told, call('remember', remember(unspoken.kept), unspoken.answer));
    await t.say(unspoken.insists, call('remember', remember(unspoken.kept, true), 'OK.'));
    expect(await afterDeleting(t, unspoken.told)).not.toContain(unspoken.told);
  });

  it('goes with one that could not be kept after reading the web', async () => {
    const t = talking();
    const first = await t.say(web.told, call('remember', remember(whole.kept), web.found), true);
    expect(first.outputs()).toContain('Not done');
    await t.say(web.yes, call('remember', remember(whole.kept), 'OK.'));
    expect(holds(await afterDeleting(t, whole.kept))).toEqual([]);
  });

  it('goes with one that was refused for the web and shares no word with it', async () => {
    const t = talking();
    const keep = () => call('remember', remember(unspoken.kept, true), unspoken.answer);
    const first = await t.say(unspoken.told, keep(), true);
    expect(first.outputs()).toContain('Not done');
    expect(await t.memories()).toEqual([]);
    await t.say(unspoken.insists, keep());
    expect(await afterDeleting(t, unspoken.told)).not.toContain(unspoken.told);
  });

  it('goes with what they asked to forget and then confirmed', async () => {
    const t = talking();
    await t.say(whole.told, call('remember', remember(whole.kept), 'OK.'));
    await t.say(forgetting.asks, [{ output: forgetting.checks }]);
    await t.say(forgetting.yes, call('forget', { refs: ['m1'] }, 'OK.'));
    const next = await t.say(whole.other, [{ output: whole.weather }]);
    expect(holds(JSON.stringify(next.request))).toEqual([]);
  });

  it('goes with a fact that was kept only after they had spoken of something else', async () => {
    const t = talking();
    const { told, kept, answer, insists, word } = whole.between;
    await t.say(told, call('remember', remember(kept), answer));
    await t.say(whole.other, [{ output: whole.weather }]);
    await t.say(insists, call('remember', remember(kept, true), 'OK.'));
    const left = await afterDeleting(t, word);
    expect(left).not.toContain(word);
    expect(left).toContain(whole.weather);
  });

  it('stays when it was refused too and speaks of something else', async () => {
    const t = talking();
    const [pills, church] = whole.twoRefused;
    for (const { told, kept } of whole.twoRefused)
      await t.say(told, call('remember', remember(kept), 'OK.'));
    await t.say(whole.asksAgain, call('remember', remember(church?.kept ?? '', true), 'OK.'));
    const left = await afterDeleting(t, church?.kept ?? '');
    expect(left).not.toContain(church?.told);
    expect(left).toContain(pills?.told);
  });

  it('stays when it belongs to another memory, or shares only a word that says little', async () => {
    const t = talking();
    const { likes, unkept } = whole;
    await t.say(unkept.told, [{ output: unkept.answer }]);
    for (const { told, kept } of likes) await t.say(told, call('remember', remember(kept), 'OK.'));
    const jazz = (await t.memories()).find(({ text }) => text === likes[2]?.kept);
    const gone = await t.s.request(`DELETE /memories/${jazz?.id}`, { query: { words: '1' } });
    expect(gone.body).toEqual({ removed: 2 });
    const seen = (await t.items()).map(({ text }) => text);
    expect(seen).toEqual(
      expect.arrayContaining([unkept.told, likes[0]?.told ?? '', likes[1]?.told ?? '']),
    );
    expect(seen).not.toContain(likes[2]?.told);
  });

  it('stays when it ended in a polite question and the reply says something by itself', async () => {
    const t = talking();
    const { answer, told, kept } = whole.polite;
    await t.say(whole.other, [{ output: answer }]);
    await t.say(told, call('remember', remember(kept), 'OK.'));
    const [memory] = await t.memories();
    const gone = await t.s.request(`DELETE /memories/${memory?.id}`, { query: { words: '1' } });
    expect(gone.body).toEqual({ removed: 2 });
    expect((await t.items()).map(({ text }) => text)).toContain(whole.other);
  });

  it('stays when it has nothing to do with it', async () => {
    const t = talking();
    await t.say(whole.other, [{ output: whole.weather }]);
    await t.say(whole.told, call('remember', remember(whole.kept), 'OK.'));
    const [memory] = await t.memories();
    await t.s.request(`DELETE /memories/${memory?.id}`);
    const next = await t.say(whole.last, [{ output: '.' }]);
    expect(holds(JSON.stringify(next.request))).toEqual([]);
    expect(JSON.stringify(next.request.history)).toContain(whole.other);
  });
});

describe('several memories that go only when the person says so on a card', () => {
  it('are gone from the next run with the words that asked for it', async () => {
    const t = talking();
    const { many } = whole;
    await t.say(many.told, [
      { calls: many.kept.map((text) => ({ name: 'remember', arguments: { text, about: 'me' } })) },
      { output: 'OK.' },
    ]);
    await t.say(many.forgets, call('forget', { refs: ['m1', 'm2', 'm3'] }, many.card));
    expect(await t.memories()).toHaveLength(3);
    const card = (await t.items()).at(-1)?.cards?.[0];
    if (card?.kind !== 'action') throw new Error('no card');
    const approved = await t.s.request(`POST /actions/${card.action.id}`, {
      body: { approve: true },
    });
    expect(approved.status).toBe(200);
    expect(await t.memories()).toEqual([]);
    const next = await t.say(whole.other, [{ output: whole.weather }]);
    expect(holds(JSON.stringify(next.request))).toEqual([]);
    const stored = JSON.stringify(t.s.sql.all('SELECT * FROM actions'));
    expect(holds(stored)).toEqual([]);
  });
});

describe('the words of a turn that the person removed', () => {
  it('are no longer offered to go with the memory', async () => {
    const t = talking();
    await t.say(whole.told, call('remember', { text: whole.kept, about: 'me' }, 'OK.'));
    const [memory] = await t.memories();
    const { turn } = (await t.items()).at(-1) ?? {};
    expect((await t.s.request(`DELETE /turns/${turn}/words`)).status).toBe(200);
    expect(await t.memories()).toMatchObject([{ text: whole.kept, words: false }]);
    expect((await t.s.request(`GET /memories/${memory?.id}/words`)).body).toEqual({ items: [] });
    const gone = await t.s.request(`DELETE /memories/${memory?.id}`, { query: { words: '1' } });
    expect(gone.body).toEqual({ removed: 0 });
  });
});

describe('all memories at once', () => {
  it('are gone from the next run with everything that was said so far', async () => {
    const t = talking();
    const { person } = whole;
    await t.say(whole.told, call('remember', { text: whole.kept, about: 'me' }, 'OK.'));
    const about = { text: person.kept, about: 'person', name: person.name };
    await t.say(person.told, call('remember', about, 'OK.'));
    await t.say(whole.asks, [{ output: whole.answer.replace('[m1]', '') }]);
    const all = await t.s.request('DELETE /memories', { body: { confirm: true } });
    expect(all.body).toEqual({ removed: 2 });

    const next = await t.say(whole.last, call('recall', { query: person.name }, '.'));
    expect(next.request.history).toBeUndefined();
    const left = JSON.stringify(next.request) + next.outputs();
    expect([...holds(left), ...(left.includes(person.kept) ? [person.kept] : [])]).toEqual([]);
    const after = await t.say(whole.other, [{ output: whole.weather }]);
    expect(after.request.history?.map(({ content }) => content).join()).toContain(whole.last);
    expect((await t.items()).map(({ text }) => text)).toContain(whole.told);
  });
});
