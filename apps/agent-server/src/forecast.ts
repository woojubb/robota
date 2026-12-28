import { routeLookup, type TForecast } from '@robota-sdk/agent-platform-robota';
import {
  HOUR,
  KST,
  KMA_URL,
  PUBLICATION_DELAY,
  local,
  validDegrees,
  isCity,
  json,
  kmaRows,
  weatherCache,
  type IKmaRow,
  type IWeatherOptions,
  type TPoint,
} from './weather-source.js';

const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const KMA = {
  title: 'Korea Meteorological Administration · short-term forecast',
  url: KMA_URL,
};
const MET = {
  title: 'MET Norway · forecast summary · CC BY 4.0',
  url: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
};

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

const unavailable = () => new Error('No fresh forecast is available');
const validIssue = (issued: number, now: number) => issued <= now && issued >= now - 12 * HOUR;

function kmaHours(rows: IKmaRow[]): IHour[] {
  const grouped = new Map<number, Map<string, number>>();
  for (const row of rows) {
    const { fcstDate, fcstTime, fcstValue } = row;
    if (
      typeof fcstDate !== 'string' ||
      typeof fcstTime !== 'string' ||
      typeof fcstValue !== 'string'
    )
      continue;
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
async function domestic(point: TPoint, now: number, options: IWeatherOptions, signal: AbortSignal) {
  const start = 2 * HOUR - KST;
  const cycle = Math.floor((now - start - PUBLICATION_DELAY) / (3 * HOUR));
  let issued = start + cycle * 3 * HOUR;
  const lastHour = local(now).slice(11, 13) === '23';
  if (lastHour && local(issued).slice(11, 13) === '23') issued -= 3 * HOUR;
  const expires = lastHour ? issued + 4 * HOUR : issued + 3 * HOUR + PUBLICATION_DELAY;
  const hours = kmaHours(await kmaRows('getVilageFcst', point, issued, options, signal));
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
  options: IWeatherOptions,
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

export function createForecast(options: IWeatherOptions = {}): TForecast {
  const sources = [
    ...(options.kmaKey ? [{ id: 'kma', lookup: weatherCache(domestic, options) }] : []),
    ...(options.metNorway ? [{ id: 'met', lookup: weatherCache(international, options) }] : []),
  ];
  return async (city, day, signal) => {
    signal.throwIfAborted();
    if (!isCity(city) || !(day === 'today' || day === 'tomorrow')) throw unavailable();
    const now = (options.now ?? Date.now)();
    const date = local(now + (day === 'today' ? 0 : 24 * HOUR)).slice(0, 10);
    try {
      return await routeLookup(
        sources.map(({ id, lookup }) => ({
          id,
          capability: 'forecast' as const,
          run: async (attempt: AbortSignal) =>
            summary(await lookup(city, now, attempt), city, date, now),
        })),
        { signal, capability: 'forecast' },
      );
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
  };
}
