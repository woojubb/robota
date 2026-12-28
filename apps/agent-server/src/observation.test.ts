import { describe, expect, it, vi } from 'vitest';

import { createObservation } from './observation.js';

const kmaKey = 'fixture+/key==';
const now = Date.parse('2026-06-30T15:09:00Z'); // 00:09 in Korea
const signal = new AbortController().signal;
const station = { nx: 60, ny: 127, baseDate: '20260630', baseTime: '2300' };
const sample = { ...station, category: 'T1H', obsrValue: '0' };
const conditions = (item: unknown[], resultCode = '00') =>
  Response.json({ response: { header: { resultCode }, body: { items: { item } } } });

describe('measured Korean weather', () => {
  it('reads the observed grid only, preserves zero and identifies the measurement hour', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        conditions([
          sample,
          { ...station, category: 'PTY', obsrValue: '5' },
          { ...station, category: 'RN1', obsrValue: '0.5' },
          { ...station, category: 'REH', obsrValue: '92' },
          { ...station, category: 'WSD', obsrValue: '2.4' },
        ]),
      );
    const observe = createObservation({ kmaKey, fetch, now: () => now });
    const result = await observe('seoul', signal);
    expect(result.text).toContain('observed 2026-06-30T23:00 KST');
    expect(result.text).toContain('0°C');
    expect(result.text).toContain('0.5 mm');
    expect(result.text).toContain('observed precipitation type: raindrops');
    expect(result.text).toContain('92%');
    expect(result.text).toContain('2.4 m/s');
    expect(result.source.title).toContain('Korea Meteorological Administration');
    expect(result.source.url).toBe('https://www.data.go.kr/data/15084084/openapi.do');
    expect(JSON.stringify(result)).not.toContain(kmaKey);
    const [input, init] = fetch.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe(
      'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst',
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      serviceKey: kmaKey,
      base_date: '20260630',
      base_time: '2300',
      nx: '60',
      ny: '127',
    });
    expect(init?.redirect).toBe('error');
  });

  it('does not infer missing precipitation or turn invalid optional fields into measurements', async () => {
    const fetch = async () =>
      conditions([
        { ...sample, obsrValue: -3.7 },
        { ...station, category: 'REH', obsrValue: -999 },
        { ...station, category: 'WSD', obsrValue: 'not measured' },
      ]);
    const { text } = await createObservation({ kmaKey, fetch, now: () => now })('seoul', signal);
    expect(text).toContain('-3.7°C');
    expect(text).not.toMatch(/not measured|-999|0 mm|no rain/i);
    expect(text).toContain('precipitation unknown');
  });

  it('rejects stale, future, mismatched, missing, predicted and ambiguous measurements even with forecasts enabled', async () => {
    const { obsrValue: _unused, ...noValue } = sample;
    for (const response of [
      conditions([{ ...sample, baseDate: '20260629' }]),
      conditions([{ ...sample, baseTime: '2200' }]),
      conditions([{ ...sample, baseDate: '20260701', baseTime: '0000' }]),
      conditions([{ ...sample, nx: 61 }]),
      conditions([{ ...sample, ny: 126 }]),
      conditions([{ ...sample, obsrValue: '' }]),
      conditions([{ ...sample, obsrValue: null }]),
      conditions([{ ...sample, obsrValue: '-999' }]),
      conditions([{ ...sample, obsrValue: '7.5 degrees' }]),
      conditions([{ ...noValue, fcstValue: '22' }]),
      conditions([{ ...sample, category: 'TMP' }]),
      conditions([sample, { ...sample, obsrValue: '1' }]),
      conditions([sample], '03'),
      new Response(' '.repeat(512_001)),
      new Response(kmaKey, { status: 429 }),
    ]) {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response);
      const observe = createObservation({ kmaKey, fetch, metNorway: true, now: () => now });
      await expect(observe('seoul', signal)).rejects.toThrow('No fresh observation');
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('coalesces readers, keeps cancellation private and expires at the next publication even after a failure', async () => {
    let at = now;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(conditions([sample]))
      .mockRejectedValueOnce(new Error(kmaKey))
      .mockResolvedValueOnce(
        conditions([{ ...sample, baseDate: '20260701', baseTime: '0000', obsrValue: '4.1' }]),
      );
    const observe = createObservation({ kmaKey, fetch, now: () => at });
    const stop = new AbortController();
    const abandoned = observe('seoul', stop.signal);
    const active = observe('seoul', signal);
    stop.abort(new Error('stopped'));
    await expect(abandoned).rejects.toThrow('stopped');
    await expect(active).resolves.toMatchObject({ text: expect.stringContaining('0°C') });
    await observe('seoul', signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    at += 60_000;
    await expect(observe('seoul', signal)).rejects.toThrow('No fresh observation');
    await expect(observe('seoul', signal)).resolves.toMatchObject({
      text: expect.stringContaining('4.1°C'),
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not serve a pending reply after the next observation becomes due', async () => {
    let at = now;
    const observe = createObservation({
      kmaKey,
      now: () => at,
      fetch: async () => {
        at += 60_000;
        return conditions([sample]);
      },
    });
    await expect(observe('seoul', signal)).rejects.toThrow('No fresh observation');
  });

  it('rejects disabled and unsupported requests before dispatch', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(createObservation({ fetch, metNorway: true })('seoul', signal)).rejects.toThrow();
    await expect(createObservation({ fetch, kmaKey })('constructor', signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
