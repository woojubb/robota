import { describe, expect, it, vi } from 'vitest';

import { createObservation } from './observation.js';
import { createForecast } from './forecast.js';

const now = Date.parse('2026-06-30T14:40:00Z'); // 23:40 in Korea
const signal = new AbortController().signal;
const kmaKey = 'fixture+/key==';

const weather = (time: string, temperature: number) => ({
  time,
  data: {
    instant: { details: { air_temperature: temperature } },
    next_1_hours: {
      summary: { symbol_code: 'rain_night' },
      details: { precipitation_amount: 0.5 },
    },
  },
});
const expires = new Date(now + 600_000).toUTCString();
const modified = new Date(now - 600_000).toUTCString();

function met(
  issued = now - 1_800_000,
  timeseries: unknown[] = [
    weather('2026-06-30T13:00:00Z', 30),
    weather('2026-06-30T14:00:00Z', 24),
    weather('2026-06-30T15:00:00Z', 19),
  ],
) {
  return Response.json(
    {
      properties: {
        meta: {
          updated_at: new Date(issued).toISOString(),
          units: { air_temperature: 'celsius', precipitation_amount: 'mm' },
        },
        timeseries,
      },
    },
    { headers: { Expires: expires, 'Last-Modified': modified } },
  );
}

function kma(baseTime = '2000', temperature = '18') {
  const item = Object.entries({ TMP: temperature, SKY: '4', PTY: '3', POP: '70' }).map(
    ([category, fcstValue]) => ({
      baseDate: '20260630',
      baseTime,
      nx: 60,
      ny: 127,
      fcstDate: '20260630',
      fcstTime: '2300',
      category,
      fcstValue,
    }),
  );
  return Response.json({ response: { header: { resultCode: '00' }, body: { items: { item } } } });
}

describe('Korean forecasts', () => {
  const midnight = Date.parse('2026-06-30T15:00:00Z');
  const nextDay = () =>
    Array.from({ length: 24 }, (_, i) =>
      weather(new Date(midnight + i * 3_600_000).toISOString().replace('.000Z', 'Z'), 12),
    );
  const forecast = (rows: unknown[]) =>
    createForecast({
      metNorway: true,
      now: () => now,
      fetch: async () => met(now, rows),
    })('busan', 'tomorrow', signal);

  it('distinguishes all hours from a gap hidden by a repeated hour', async () => {
    const rows = nextDay();
    const full = await forecast(rows);
    expect(full.text).toContain('Full day: 24/24 hours');
    expect(full.text).toContain('Precipitation data: 24/24 hours');
    rows[9] = rows[10]!;
    const sparse = await forecast(rows);
    expect(sparse.text).toContain('Partial day: 23/24 hours');
    expect(sparse.text).toContain('Missing: 09:00');
    expect(sparse.text).toContain('Precipitation data: 23/24 hours');
  });

  it('does not turn a missing precipitation period into a dry hour', async () => {
    const rows = nextDay();
    const result = await forecast(
      rows.map(({ time, data }, i) =>
        i === 5 ? { time, data: { instant: data.instant } } : { time, data },
      ),
    );
    expect(result.text).toContain('Full day: 24/24 hours');
    expect(result.text).toContain('Precipitation data: 23/24 hours');
    expect(result.text).toContain('05:00 12°C precipitation unknown');
  });

  it('credits the shared KMA page accurately even when citations are deduplicated by URL', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(kma())
      .mockResolvedValueOnce(
        Response.json({
          response: {
            header: { resultCode: '00' },
            body: {
              items: {
                item: [
                  {
                    baseDate: '20260630',
                    baseTime: '2300',
                    nx: 60,
                    ny: 127,
                    category: 'T1H',
                    obsrValue: '17',
                  },
                ],
              },
            },
          },
        }),
      );
    const options = { kmaKey, fetch, now: () => now };
    const predicted = await createForecast(options)('seoul', 'today', signal);
    const measured = await createObservation(options)('seoul', signal);
    expect(predicted.source).toEqual(measured.source);
    expect(measured.source.title).toBe('Korea Meteorological Administration · city weather');
    expect(measured.text).toContain('observed');
    expect(predicted.text).toContain('forecast only');
  });

  it('uses the last available domestic cycle covering this evening, with a decoded key, never the next day alone', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(kma());
    const ask = createForecast({ metNorway: true, kmaKey, fetch, now: () => now });
    const { text, source } = await ask('seoul', 'today', signal);
    expect(text).toContain('Partial day: 1/24 hours');
    expect(text).toContain('23:00 18°C snow 70% precipitation probability');
    expect(text).toContain('issued 2026-06-30T20:00 KST');
    expect(source.url).toBe('https://www.data.go.kr/data/15084084/openapi.do');
    expect(JSON.stringify({ text, source })).not.toContain(kmaKey);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin).toBe('https://apis.data.go.kr');
    expect(init?.redirect).toBe('error');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      nx: '60',
      ny: '127',
      serviceKey: kmaKey,
      base_date: '20260630',
      base_time: '2000',
    });
  });

  it('requests yesterday’s 23:00 cycle just after midnight and falls back on missing matching data', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(kma())
      .mockResolvedValueOnce(met());
    const ask = createForecast({ metNorway: true, kmaKey, fetch, now: () => now + 1_260_000 });
    const result = await ask('busan', 'today', signal);
    const url = new URL(String(fetch.mock.calls[0]![0]));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      nx: '98',
      ny: '76',
      base_date: '20260630',
      base_time: '2300',
    });
    expect(String(fetch.mock.calls[1]![0])).toBe(
      'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=35.18&lon=129.08',
    );
    expect(result.text).toContain('2026-07-01 KST');
    expect(result.text).toContain('00:00 19°C');
    expect(result.text).not.toContain('23:00 18°C');
  });

  it('shows the remaining hours for today, tomorrow separately, with attribution and one revalidation at expiry', async () => {
    let clock = now;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(met())
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const ask = createForecast({ metNorway: true, fetch, now: () => clock });
    const today = await ask('seoul', 'today', signal);
    expect(today.text).toContain('23:00 24°C rain 0.5 mm');
    expect(today.text).not.toContain('19°C');
    expect(today.text).not.toContain('30°C');
    expect(today.text).toContain('https://creativecommons.org/licenses/by/4.0/');
    expect(today.source.title).toContain('MET Norway');
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('user-agent')).toContain(
      'https://robota.io',
    );
    const next = await ask('seoul', 'tomorrow', signal);
    expect(next.text).toContain('00:00 19°C');
    expect(next.text).not.toContain('24°C');
    expect(fetch).toHaveBeenCalledTimes(1);
    clock += 600_000;
    await expect(ask('seoul', 'tomorrow', signal)).resolves.toEqual(next);
    expect(new Headers(fetch.mock.calls[1]![1]?.headers).get('if-modified-since')).toBe(modified);
  });

  it('rejects unsupported places and providers without touching the network', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const name of ['constructor', '__proto__', 'seoul?address=private']) {
      await expect(
        createForecast({ metNorway: true, fetch })(name, 'today', signal),
      ).rejects.toThrow();
    }
    await expect(createForecast({ fetch })('seoul', 'today', signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not disclose credentials, retry against another provider without permission or invent missing measurements', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error(kmaKey))
      .mockResolvedValueOnce(kma('2000', '-999'));
    for (let index = 0; index < 2; index++) {
      await expect(
        createForecast({ kmaKey, fetch, now: () => now })('seoul', 'today', signal),
      ).rejects.toThrow('No fresh forecast is available');
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      fetch.mock.calls.every(([url]) => new URL(String(url)).hostname === 'apis.data.go.kr'),
    ).toBe(true);
  });

  it('refuses stale reports, service errors and oversized data', async () => {
    for (const response of [
      met(now - 13 * 3_600_000),
      new Response(null, { status: 429 }),
      new Response(' '.repeat(512_001)),
    ]) {
      const ask = createForecast({ metNorway: true, fetch: async () => response, now: () => now });
      await expect(ask('seoul', 'today', signal)).rejects.toThrow('No fresh forecast');
    }
  });

  it('coalesces current lookups and permits independent cancellation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(met());
    const ask = createForecast({ metNorway: true, fetch, now: () => now });
    const stop = new AbortController();
    const first = ask('seoul', 'today', stop.signal);
    const second = ask('seoul', 'tomorrow', signal);
    stop.abort(new Error('stopped'));
    await expect(first).rejects.toThrow('stopped');
    await expect(second).resolves.toMatchObject({ text: expect.stringContaining('00:00 19°C') });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels an abandoned domestic request without falling through to another provider', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(
        async (_, init) =>
          new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      );
    const ask = createForecast({ kmaKey, metNorway: true, fetch, now: () => now });
    const stop = new AbortController();
    const request = ask('seoul', 'today', stop.signal);
    stop.abort(new Error('stopped'));
    await expect(request).rejects.toThrow('stopped');
    expect(fetch.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
