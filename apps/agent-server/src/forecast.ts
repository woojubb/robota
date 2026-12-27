/** Only the public city centre and its corresponding 5 km forecast grid are used. */
import type { FORECAST_CITIES, TForecast } from '@robota-sdk/agent-platform-robota';

import { bodyOf } from './response-body.js';

type TPoint = [latitude: number, longitude: number, x: number, y: number];
type TCity = (typeof FORECAST_CITIES)[number];
const CITIES: Record<TCity, TPoint> = {
  seoul: [37.57, 126.98, 60, 127],
  busan: [35.18, 129.08, 98, 76],
  incheon: [37.46, 126.71, 55, 124],
  daegu: [35.87, 128.6, 89, 90],
  daejeon: [36.35, 127.39, 67, 100],
  gwangju: [35.16, 126.85, 58, 74],
  ulsan: [35.54, 129.31, 102, 84],
  sejong: [36.48, 127.29, 66, 103],
  suwon: [37.26, 127.03, 61, 120],
  jeju: [33.5, 126.53, 53, 38],
  gangneung: [37.75, 128.88, 92, 131],
  chuncheon: [37.88, 127.73, 73, 134],
  cheongju: [36.64, 127.49, 69, 107],
  jeonju: [35.82, 127.15, 63, 89],
  pohang: [36.02, 129.34, 102, 94],
  changwon: [35.23, 128.68, 91, 77],
  goyang: [37.66, 126.83, 57, 129],
  seongnam: [37.42, 127.13, 62, 124],
  yongin: [37.24, 127.18, 63, 120],
  cheonan: [36.82, 127.11, 62, 111],
  yeosu: [34.76, 127.66, 73, 66],
  mokpo: [34.81, 126.39, 50, 67],
  gyeongju: [35.86, 129.22, 100, 91],
  sokcho: [38.21, 128.59, 87, 141],
};

const HOUR = 3_600_000;
const KST = 9 * HOUR;
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const KMA = {
  title: 'Korea Meteorological Administration · short-term forecast',
  url: 'https://www.data.go.kr/data/15084084/openapi.do',
};
const MET = {
  title: 'MET Norway · forecast summary · CC BY 4.0',
  url: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
};

interface IOptions {
  kmaKey?: string;
  /** Enable only after accepting the service's terms and providing attribution. */
  metNorway?: boolean;
  now?: () => number;
  fetch?: typeof fetch;
}

interface IHour {
  at: number;
  degrees: number;
  weather: string;
  precipitation?: string;
}

interface IForecast {
  source: typeof MET;
  issued: number;
  hours: IHour[];
  expires: number;
  modified?: string;
}

const local = (time: number) => new Date(time + KST).toISOString().slice(0, 16);
const unavailable = () => new Error('No fresh forecast is available');
const validDegrees = (value: number) => value >= -60 && value <= 60;
const validIssue = (issued: number, now: number) => issued <= now && issued >= now - 12 * HOUR;

/** Limit decompressed input too. Errors on either path can contain the credential-bearing URL. */
async function json(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw unavailable();
  const { bytes, more } = await bodyOf(response, 512_000);
  if (more) throw unavailable();
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

interface IKmaRow {
  baseDate: string;
  baseTime: string;
  fcstDate: string;
  fcstTime: string;
  category: string;
  fcstValue: string;
}

function kmaHours(data: unknown, date: string, time: string): IHour[] {
  const { response } = data as {
    response: { header: { resultCode: string }; body: { items: { item: IKmaRow[] } } };
  };
  if (response.header.resultCode !== '00') throw unavailable();
  const grouped = new Map<number, Map<string, number>>();
  for (const row of response.body.items.item) {
    if (row.baseDate !== date || row.baseTime !== time) continue;
    const { fcstDate, fcstTime, fcstValue } = row;
    if (!/^\d{8}$/u.test(fcstDate) || !/^([01]\d|2[0-3])00$/u.test(fcstTime)) continue;
    if (!/^-?\d+(\.\d+)?$/u.test(fcstValue)) continue;
    const day = fcstDate.replace(/^(\d{4})(\d{2})(\d{2})$/u, '$1-$2-$3');
    const at = Date.parse(`${day}T${fcstTime.slice(0, 2)}:00:00+09:00`);
    const hour = grouped.get(at) ?? new Map<string, number>();
    hour.set(row.category, Number(fcstValue));
    grouped.set(at, hour);
  }
  const sky = ['', 'clear', 'partly cloudy', 'mostly cloudy', 'overcast'];
  const wet = ['', 'rain', 'rain and snow', 'snow', 'showers'];
  const hours: IHour[] = [];
  for (const [at, hour] of grouped) {
    const degrees = hour.get('TMP') ?? NaN;
    if (!validDegrees(degrees)) continue;
    const pop = hour.get('POP') ?? NaN;
    const weather = wet[hour.get('PTY') ?? 0] || sky[hour.get('SKY') ?? 0] || '';
    const chance = pop >= 0 && pop <= 100 ? `${pop}% precipitation probability` : undefined;
    hours.push({ at, degrees, weather, precipitation: chance });
  }
  return hours;
}

/** New issues at 02, 05, …, 23 KST. Allow ten minutes for publication. The 23 issue starts tomorrow. */
async function domestic(point: TPoint, now: number, options: IOptions, signal: AbortSignal) {
  const start = 2 * HOUR - KST;
  const cycle = Math.floor((now - start - 600_000) / (3 * HOUR));
  let issued = start + cycle * 3 * HOUR;
  const lastHour = local(now).slice(11, 13) === '23';
  if (lastHour && local(issued).slice(11, 13) === '23') issued -= 3 * HOUR;
  const expires = lastHour ? issued + 4 * HOUR : issued + 3 * HOUR + 600_000;
  const date = local(issued).slice(0, 10).replaceAll('-', '');
  const time = local(issued).slice(11, 13) + '00';
  const url = new URL('https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst');
  url.search = new URLSearchParams({
    serviceKey: options.kmaKey ?? '',
    base_date: date,
    base_time: time,
    dataType: 'JSON',
    nx: String(point[2]),
    ny: String(point[3]),
    numOfRows: '1000',
    pageNo: '1',
  }).toString();
  const response = await (options.fetch ?? fetch)(url, { signal, redirect: 'error' });
  const hours = kmaHours(await json(response), date, time);
  return { source: KMA, issued, hours, expires };
}

interface IMetData {
  meta: { updated_at: string; units: { air_temperature: string; precipitation_amount: string } };
  timeseries: {
    time: string;
    data: {
      instant: { details: { air_temperature: number } };
      next_1_hours?: {
        summary: { symbol_code: string };
        details: { precipitation_amount: number };
      };
    };
  }[];
}

/** Keep only structured values, never upstream prose or error messages. */
function metHours(properties: IMetData): IHour[] {
  const { units } = properties.meta;
  if (units.air_temperature !== 'celsius') throw unavailable();
  const hours: IHour[] = [];
  for (const { time, data } of properties.timeseries) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/u.test(time)) continue;
    const degrees = data.instant.details.air_temperature;
    const at = Date.parse(time);
    if (!Number.isFinite(at) || !Number.isFinite(degrees) || !validDegrees(degrees)) continue;
    const next = data.next_1_hours;
    const code = next?.summary.symbol_code.split('_')[0] ?? '';
    const weather =
      /^(light|heavy)?(clearsky|fair|partlycloudy|cloudy|fog|rain|snow|sleet)(showers)?(andthunder)?$/u.test(
        code,
      )
        ? code
        : '';
    const amount = next?.details.precipitation_amount ?? NaN;
    const rain =
      units.precipitation_amount === 'mm' && Number.isFinite(amount) && amount >= 0 && amount <= 500
        ? `${amount} mm`
        : undefined;
    hours.push({ at, degrees, weather, precipitation: rain });
  }
  return hours;
}

async function international(
  [lat, lon]: TPoint,
  now: number,
  options: IOptions,
  signal: AbortSignal,
  previous?: IForecast,
): Promise<IForecast> {
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`;
  const headers = new Headers({ 'User-Agent': 'RobotaWeather/1.0 (+https://robota.io)' });
  if (previous?.modified) headers.set('If-Modified-Since', previous.modified);
  const response = await (options.fetch ?? fetch)(url, { signal, headers, redirect: 'error' });
  const until = Date.parse(response.headers.get('Expires') ?? '');
  const expires = until > now ? until : now + 600_000;
  if (response.status === 304 && previous?.modified) return { ...previous, expires };
  const { properties } = (await json(response)) as { properties: IMetData };
  const issued = Date.parse(properties.meta.updated_at);
  const modified = response.headers.get('Last-Modified') ?? undefined;
  return { source: MET, issued, hours: metHours(properties), expires, modified };
}

function summary(forecast: IForecast, city: string, date: string, now: number) {
  if (!validIssue(forecast.issued, now)) throw unavailable();
  const byHour = new Map<number, IHour>();
  for (const hour of forecast.hours) {
    if (hour.at + HOUR > now && local(hour.at).startsWith(date)) byHour.set(hour.at, hour);
  }
  if (!byHour.size) throw unavailable();
  const midnight = Date.parse(date + 'T00:00:00+09:00');
  const missing: string[] = [];
  const timeline: string[] = [];
  let precipitationHours = 0;
  for (let at = midnight; at < midnight + 24 * HOUR; at += HOUR) {
    const clock = local(at).slice(11);
    const hour = byHour.get(at);
    if (!hour) {
      missing.push(clock);
      continue;
    }
    if (hour.precipitation !== undefined) precipitationHours++;
    timeline.push(
      [clock, `${hour.degrees}°C`, hour.weather, hour.precipitation ?? 'precipitation unknown']
        .filter(Boolean)
        .join(' '),
    );
  }
  const coverage = missing.length
    ? `Partial day: ${timeline.length}/24 hours. Missing: ${missing.join(', ')}. Report only listed hours, never a whole-day high or low.`
    : 'Full day: 24/24 hours.';
  const { source } = forecast;
  const credit = source !== KMA ? ` (${LICENSE})` : '';
  return {
    text: [
      `${city}, South Korea · ${date} KST · forecast only, issued ${local(forecast.issued)} KST.`,
      coverage,
      `Precipitation data: ${precipitationHours}/24 hours.` +
        (precipitationHours < 24
          ? ' Missing data is unknown. Limit rain or snow claims to the covered times.'
          : ''),
      timeline.join(' | '),
      source.title + credit,
    ].join('\n'),
    source: { ...source },
  };
}

interface IReading {
  fetching: Promise<IForecast>;
  controller: AbortController;
  waiting: number;
}

/** A second caller in the same city can share the lookup, yet cancel independently. */
async function receive(reading: IReading, signal: AbortSignal) {
  let abort: () => void = () => undefined;
  const promise = new Promise<never>((_, reject) => {
    abort = () => reject(unavailable());
    signal.addEventListener('abort', abort, { once: true });
  });
  reading.waiting += 1;
  try {
    return await Promise.race([reading.fetching, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
    reading.waiting -= 1;
    if (reading.waiting === 0) reading.controller.abort();
  }
}

/** One bounded cache per source and city, shared between dates. No queries or account data. */
export function createForecast(options: IOptions = {}): TForecast {
  const cached = new Map<string, IForecast>();
  const pending = new Map<string, IReading>();
  async function load(city: TCity, source: typeof KMA, now: number, signal: AbortSignal) {
    const key = source.title + city;
    const previous = cached.get(key);
    if (previous && previous.expires > now) return previous;
    const current = pending.get(key);
    if (current && !current.controller.signal.aborted) return receive(current, signal);
    const controller = new AbortController();
    const bounded = AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]);
    const point = CITIES[city];
    const fetching = (
      source === KMA
        ? domestic(point, now, options, bounded)
        : international(point, now, options, bounded, previous)
    )
      .then((forecast) => {
        bounded.throwIfAborted();
        cached.set(key, forecast);
        return forecast;
      })
      .finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
    const reading = { fetching, controller, waiting: 0 };
    pending.set(key, reading);
    return receive(reading, signal);
  }
  return async (city, day, signal) => {
    signal.throwIfAborted();
    if (!Object.hasOwn(CITIES, city) || !(day === 'today' || day === 'tomorrow'))
      throw unavailable();
    const now = (options.now ?? Date.now)();
    const date = local(now + (day === 'today' ? 0 : 24 * HOUR)).slice(0, 10);
    for (const source of [options.kmaKey && KMA, options.metNorway && MET]) {
      if (!source) continue;
      try {
        const forecast = await load(city as TCity, source, now, signal);
        signal.throwIfAborted();
        return summary(forecast, city, date, now);
      } catch {
        signal.throwIfAborted();
      }
    }
    throw unavailable();
  };
}
