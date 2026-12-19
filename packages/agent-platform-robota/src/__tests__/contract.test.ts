/** `agent.run@1` as its caller reads and answers it. */
import { describe, expect, it } from 'vitest';

import { MAX_BODY_BYTES, type IRunView } from '@robota-sdk/agent-platform/client';

import {
  MAX_TOOL_OUTPUT_CHARS,
  answerWith,
  askedOf,
  estimateTokens,
  isOver,
  sourcesOf,
  stepsOf,
  useOf,
  type IAgentToolOutput,
} from '../contract/index.js';

const run = (more: object): IRunView => ({
  id: 'run-00000001',
  projectId: 'p_1',
  capability: 'agent.run@1',
  status: 'running',
  createdAt: '2026-12-20T00:00:00.000Z',
  ...more,
});
const result = (id: string, name: string, more: object = {}) => ({
  type: 'tool_result',
  id,
  name,
  output: '',
  ...more,
});
const page = (n: number) => ({ title: `Page ${n}`, url: `https://example.com/${n}` });

describe('reading a run', () => {
  it('knows when it is over', () => {
    const over = (status: string) => isOver(run({ status }));
    expect(['succeeded', 'failed', 'cancelled'].map(over)).toEqual([true, true, true]);
    expect(['queued', 'running', 'requires_action'].map(over)).toEqual([false, false, false]);
  });

  it('gives the steps it knows, each whole', () => {
    const steps = [
      { type: 'message', text: 'Hello.' },
      { type: 'tool_call', id: 'a', name: 'recall', arguments: { query: 'tea' } },
      result('a', 'recall'),
    ];
    expect(stepsOf(run({ steps }))).toEqual(steps);
    const odd = [{ type: 'thought', text: 'x' }, { type: 'message' }, 'x', null, { type: 5 }];
    expect(stepsOf(run({ steps: [...odd, ...steps] }))).toEqual(steps);
    expect(stepsOf(run({ steps: [{ type: 'tool_call', id: 'a', name: 'recall' }] }))).toEqual([
      { type: 'tool_call', id: 'a', name: 'recall', arguments: {} },
    ]);
    for (const none of [{}, { steps: 'x' }]) expect(stepsOf(run(none))).toEqual([]);
  });

  it('says what it asks of its caller, and nothing once it was answered', () => {
    const toolCalls = [{ id: 'a', name: 'recall', arguments: { query: 'tea' } }];
    const action = { id: 'act_1', request: { toolCalls }, expiresAt: '' };
    expect(askedOf(run({ status: 'requires_action', action }))).toEqual({ id: 'act_1', toolCalls });
    expect(askedOf(run({ action: { ...action, request: {} } }))).toEqual({
      id: 'act_1',
      toolCalls: [],
    });
    expect(askedOf(run({}))).toBeUndefined();
  });

  it('names every page its web tools brought once, those it read first', () => {
    const steps = [
      result('a', 'web_search', { sources: [page(1), page(2)] }),
      result('b', 'recall', { sources: [page(9)] }),
      result('c', 'read_page', { sources: [page(2)] }),
      result('d', 'web_search', { sources: [page(3), { title: 'x' }, null] }),
      result('e', 'web_search'),
    ];
    expect(sourcesOf(run({ steps })).map(({ url }) => url.slice(-1))).toEqual(['2', '1', '3']);
  });

  it('says what it used in whole numbers, or that nobody said', () => {
    const used = (usage: unknown) => useOf(run({ usage }));
    expect(used({ units: 12.2, detail: { webSearches: 2 } })).toEqual({ units: 13, searches: 2 });
    expect(used({ units: 5, detail: {} })).toEqual({ units: 5, searches: 0 });
    for (const unclear of [undefined, {}, { units: -1 }, { units: Number.NaN }, { units: '5' }])
      expect(used(unclear)).toBeUndefined();
  });

  it('estimates the tokens of a text', () => {
    expect([estimateTokens(''), estimateTokens('four'), estimateTokens('fives')]).toEqual([
      0, 1, 2,
    ]);
    expect(estimateTokens('\uc548\ub155 ok')).toBe(3);
  });
});

describe('answering a run', () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const body = (results: IAgentToolOutput[]) =>
    bytes({ actionId: 'act_'.padEnd(64, 'x'), answer: answerWith(results) });
  const output = (id: number, text: unknown): IAgentToolOutput => ({
    toolCallId: `call_${id}`,
    output: text,
  });

  it('leaves results that fit as they are', () => {
    const results = [output(1, 'Found.'), { ...output(2, { rows: 3 }), isError: true }];
    expect(answerWith(results)).toEqual({ toolResults: results });
    const decided = [{ toolCallId: 'call_3', approve: false, reason: 'Not now' }];
    expect(answerWith(decided)).toEqual({ toolResults: decided });
  });

  it('shortens one that is longer than an output may be, at its end, and says so', () => {
    const [one] = answerWith([output(1, 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 1))]).toolResults;
    const text = String((one as IAgentToolOutput).output);
    expect(text).toHaveLength(MAX_TOOL_OUTPUT_CHARS);
    expect(text).toMatch(/^x+ … \(cut to fit\)$/u);
    const data = { rows: Array.from({ length: 9_000 }, (_, n) => n) };
    const [other] = answerWith([output(1, data)]).toolResults;
    expect(String((other as IAgentToolOutput).output)).toMatch(/^\{"rows":\[0,1,.*cut to fit\)$/u);
  });

  it('keeps all of them together under what the platform takes, and answers every call', () => {
    for (const text of ['\uac00'.repeat(12_000), '"\n'.repeat(15_000), '\u{1f600}'.repeat(16_000)])
      for (const calls of [1, 2, 7, 20, 40, 300]) {
        const results = Array.from({ length: calls }, (_, n) => output(n, text));
        const fitted = answerWith(results).toolResults as IAgentToolOutput<string>[];
        expect(fitted.map(({ toolCallId }) => toolCallId)).toEqual(
          results.map(({ toolCallId }) => toolCallId),
        );
        expect(body(results), String(calls)).toBeLessThan(MAX_BODY_BYTES);
        for (const one of fitted) {
          expect(one.output.length).toBeGreaterThan(0);
          expect(one.output).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
        }
      }
  });

  it('gives the earlier results more room than the later ones', () => {
    const results = Array.from({ length: 5 }, (_, n) => output(n, '\uac00'.repeat(12_000)));
    const lengths = (answerWith(results).toolResults as IAgentToolOutput<string>[]).map(
      (one) => one.output.length,
    );
    expect(lengths[0]).toBe(12_000);
    expect(lengths.at(-1)).toBeLessThan(1_000);
  });
});
