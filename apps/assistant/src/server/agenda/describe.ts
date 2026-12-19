/** Entries in words for a model: what is stored, with weekday, date, time and zone, to be repeated as it is. */
import type { IEntryView, IRepeat } from '../../shared/contract';
import { namedDate, namedMoment, WEEKDAYS } from '../time/named';
import { zonedParts } from '../time/zone';

const MINUTE_MS = 60_000;
const SHORTEST_MONTH = 28;

function rhythm({ every, days = [] }: IRepeat, start: string): string {
  const day = Number(start.slice(-2));
  const shorter = day > SHORTEST_MONTH ? ', or the last day of a shorter month' : '';
  switch (every) {
    case 'day':
      return 'every day';
    case 'weekday':
      return 'every weekday, Monday to Friday';
    case 'week':
      return `every week on ${days.map((one) => WEEKDAYS[one - 1]).join(', ')}`;
    case 'month':
      return `every month on day ${day}${shorter}`;
    case 'year':
      return `every year on ${namedDate(start).split(' ').slice(1, -1).join(' ')}`;
  }
}

/** When an appointment is mentioned: not always as long before as was asked for. */
function mention(view: IEntryView, zone: string): string {
  if (view.kind !== 'appointment' || view.state !== 'open') return '';
  if (!view.speaksAt) return '; it begins too soon for a reminder, you will not speak before it';
  const speaksAt = Date.parse(view.speaksAt);
  const minutes = (Date.parse(view.at ?? view.speaksAt) - speaksAt) / MINUTE_MS;
  const shortened = minutes > 0 && minutes < (view.leadMinutes ?? 0);
  const when = `you remind them ${namedMoment(speaksAt, zone)}`;
  return shortened ? `; ${when}, only ${minutes} minutes before because it is soon` : `; ${when}`;
}

export function describe(view: IEntryView, zone: string): string {
  const name = `${view.kind} ${JSON.stringify(view.title)}`;
  if (!view.at) return `${name}, ${view.date ? `for ${namedDate(view.date)}` : 'no date'}`;
  const start = view.date ?? zonedParts(Date.parse(view.at), zone).date;
  const how = view.repeat ? `${rhythm(view.repeat, start)}, next` : 'once,';
  return `${name}, ${how} ${namedMoment(Date.parse(view.at), zone)}${mention(view, zone)}`;
}
