import { routeLookup, type TObservation } from '@robota-sdk/agent-platform-robota';

import {
  HOUR,
  KMA_URL,
  PUBLICATION_DELAY,
  isCity,
  kmaRows,
  local,
  validDegrees,
  weatherCache,
  type IWeatherOptions,
  type TPoint,
} from './weather-source.js';

const source = {
  title: 'Korea Meteorological Administration · weather observation',
  url: KMA_URL,
};
// Observation weather codes differ from those used by the village forecast.
const precipitation = [
  'none',
  'rain',
  'rain and snow',
  'snow',
  'unknown',
  'raindrops',
  'raindrops and flurries',
  'flurries',
];
const unavailable = () => new Error('No fresh observation is available');

/** The portal exposes representative measurements for each city grid at the top of the hour. */
function measurementHour(now: number) {
  return Math.floor((now - PUBLICATION_DELAY) / HOUR) * HOUR;
}

async function measured(point: TPoint, now: number, options: IWeatherOptions, signal: AbortSignal) {
  const issued = measurementHour(now);
  const rows = await kmaRows('getUltraSrtNcst', point, issued, options, signal);
  const values = new Map<string, number>();
  for (const { category, obsrValue, fcstValue, fcstDate, fcstTime } of rows) {
    if (
      fcstValue !== undefined ||
      fcstDate !== undefined ||
      fcstTime !== undefined ||
      values.has(category)
    )
      throw unavailable();
    if (
      typeof obsrValue === 'number' ||
      (typeof obsrValue === 'string' && /^-?\d+(\.\d+)?$/u.test(obsrValue))
    ) {
      values.set(category, Number(obsrValue));
    } else values.set(category, NaN);
  }
  const degrees = values.get('T1H') ?? NaN;
  if (!validDegrees(degrees)) throw unavailable();
  const rain = values.get('RN1') ?? NaN;
  const humidity = values.get('REH') ?? NaN;
  const wind = values.get('WSD') ?? NaN;
  const text = [
    `temperature ${degrees}°C`,
    `observed precipitation type: ${precipitation[values.get('PTY') ?? NaN] ?? 'unknown'}`,
    rain >= 0 && rain <= 500 ? `preceding hour precipitation ${rain} mm` : 'precipitation unknown',
    humidity >= 0 && humidity <= 100 ? `relative humidity ${humidity}%` : 'humidity unknown',
    wind >= 0 && wind <= 150 ? `wind speed ${wind} m/s` : 'wind speed unknown',
  ].join(', ');
  return { issued, text, expires: issued + HOUR + PUBLICATION_DELAY };
}

export function createObservation(options: IWeatherOptions = {}): TObservation {
  const load = weatherCache(measured, options);
  const clock = options.now ?? Date.now;
  return async (city, signal) => {
    signal.throwIfAborted();
    if (!isCity(city) || !options.kmaKey) throw unavailable();
    try {
      return await routeLookup(
        [
          {
            id: 'kma',
            capability: 'observation',
            run: async (attempt) => {
              const { issued, text } = await load(city, clock(), attempt);
              // An outstanding request may have crossed a publication boundary.
              if (issued !== measurementHour(clock())) throw unavailable();
              return {
                text: `${city}, South Korea · observed ${local(issued)} KST. ${text}. ${source.title}.`,
                source: { ...source },
              };
            },
          },
        ],
        { signal, capability: 'observation' },
      );
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
  };
}
