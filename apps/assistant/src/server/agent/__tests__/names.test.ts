import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import cases from '../__fixtures__/names.json';
import { partsOf, withheldNames } from '../names';

describe('what must not leave with a search', () => {
  it.each(cases.parts)('of the name $name', ({ name, withheld }) => {
    expect(partsOf(name)).toEqual(withheld);
  });

  it('is named in the order in which it matters, as far as the platform takes it', () => {
    const { names, words, memory, used, callMe, withheld } = cases.order;
    const own = { email: 'jiwoo@example.com', callMe };
    const last = (name: string) => (used as Record<string, string>)[name] ?? '';
    expect(withheldNames(own, names, last, `${words}\n${memory}`)).toEqual(withheld);
    const lettered = (at: number) =>
      `N${[...String(at)].map((digit) => 'abcdefghij'[Number(digit)]).join('')}x`;
    const many = Array.from({ length: 900 }, (_, at) => `${lettered(at)} ${'y'.repeat(30)}`);
    const all = withheldNames(own, many, () => '', `For ${lettered(899)}`);
    expect(all[0]).toContain(lettered(899));
    expect(all.length).toBeGreaterThan(300);
    expect(all.length).toBeLessThanOrEqual(600);
    expect(new TextEncoder().encode(JSON.stringify(all)).length).toBeLessThanOrEqual(16_384);
  });

  it('holds the parts of a name the person told, on the whole person', async () => {
    const s = stage();
    const [first] = cases.parts;
    const body = { text: 'likes tea', about: 'person', name: first?.name };
    expect((await s.request('POST /memories', { body })).status).toBe(200);
    const { web } = s.ports.agent.compose({ words: 'Find tea', searches: 2 }).request as {
      web: { withhold: string[] };
    };
    // It stands in a memory this run reads.
    expect(web.withhold).toEqual([...(first?.withheld ?? []), 'jiwoo@example.com']);
  });
});
