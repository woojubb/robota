/** Only public city centres and their corresponding 5 km grids are sent upstream. */
import type { FORECAST_CITIES } from '@robota-sdk/agent-platform-robota';

import { bodyOf } from './response-body.js';

export type TPoint = [latitude: number, longitude: number, x: number, y: number];
export type TCity = (typeof FORECAST_CITIES)[number];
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

export const HOUR = 3_600_000;
export const KST = 9 * HOUR;

/** One portal covers both operations. Readers display each source URL only once. */
export const KMA = {
  title: 'Korea Meteorological Administration · city weather',
  url: 'https://www.data.go.kr/data/15084084/openapi.do',
};
export const PUBLICATION_DELAY = 10 * 60_000;
export const isCity = (city: string): city is TCity => Object.hasOwn(CITIES, city);
export const local = (time: number) => new Date(time + KST).toISOString().slice(0, 16);
export const validDegrees = (value: number) => value >= -60 && value <= 60;

export interface IWeatherOptions {
  kmaKey?: string;
  /** Enable only after accepting the service's terms and providing attribution. */
  metNorway?: boolean;
  now?: () => number;
  fetch?: typeof fetch;
}

const unavailable = () => new Error('Weather data unavailable');

/** Limit decompressed input too. Errors on either path can contain the credential-bearing URL. */
export async function json(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw unavailable();
  }
  const { bytes, more } = await bodyOf(response, 512_000);
  if (more) throw unavailable();
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export interface IKmaRow {
  baseDate: string;
  baseTime: string;
  nx: number | string;
  ny: number | string;
  category: string;
  fcstDate?: string;
  fcstTime?: string;
  fcstValue?: string;
  obsrValue?: unknown;
}

export async function kmaRows(
  operation: 'getVilageFcst' | 'getUltraSrtNcst',
  point: TPoint,
  issued: number,
  options: IWeatherOptions,
  signal: AbortSignal,
): Promise<IKmaRow[]> {
  if (!options.kmaKey) throw unavailable();
  const date = local(issued).slice(0, 10).replaceAll('-', '');
  const time = local(issued).slice(11, 13) + '00';
  const url = new URL(`https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/${operation}`);
  url.search = new URLSearchParams({
    serviceKey: options.kmaKey,
    base_date: date,
    base_time: time,
    dataType: 'JSON',
    nx: String(point[2]),
    ny: String(point[3]),
    numOfRows: '1000',
    pageNo: '1',
  }).toString();
  const response = await (options.fetch ?? fetch)(url, { signal, redirect: 'error' });
  const { response: data } = (await json(response)) as {
    response: { header: { resultCode: string }; body: { items: { item: IKmaRow[] } } };
  };
  if (data.header.resultCode !== '00') throw unavailable();
  const rows = data.body.items.item;
  if (
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.some(
      (row) =>
        row.baseDate !== date ||
        row.baseTime !== time ||
        (row.nx !== point[2] && row.nx !== String(point[2])) ||
        (row.ny !== point[3] && row.ny !== String(point[3])),
    )
  )
    throw unavailable();
  return rows;
}

interface IReading<T> {
  fetching: Promise<T>;
  controller: AbortController;
  waiting: number;
}

/** A second caller in the same city can share the lookup, yet cancel independently. */
async function receive<T>(reading: IReading<T>, signal: AbortSignal) {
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

type TReader<T> = (
  point: TPoint,
  now: number,
  options: IWeatherOptions,
  signal: AbortSignal,
  previous?: T,
) => Promise<T>;

/** Each source owns its own bounded cache of public reports, indexed only by city. */
export function weatherCache<T extends { expires: number }>(
  read: TReader<T>,
  options: IWeatherOptions,
) {
  const cached = new Map<TCity, T>();
  const pending = new Map<TCity, IReading<T>>();
  return async (city: TCity, now: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    const previous = cached.get(city);
    if (previous && previous.expires > now) return previous;
    const current = pending.get(city);
    if (current && !current.controller.signal.aborted) return receive(current, signal);
    const controller = new AbortController();
    const bounded = AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]);
    const fetching = read(CITIES[city], now, options, bounded, previous)
      .then((report) => {
        bounded.throwIfAborted();
        cached.set(city, report);
        return report;
      })
      .finally(() => {
        if (pending.get(city)?.controller === controller) pending.delete(city);
      });
    const reading = { fetching, controller, waiting: 0 };
    pending.set(city, reading);
    return receive(reading, signal);
  };
}
