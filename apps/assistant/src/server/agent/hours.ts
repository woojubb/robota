/**
 * Korean hours counted to 24, which a model copies from its tools and nobody says, as people say them.
 * The signs around a number are those of the app's own way to say a time, read the other way round.
 */
import { sayTime } from '../messages/times';
import ko from '../messages/times/ko.json';

const [, HOUR = ''] = ko.whole.split('{hour}');
const HALF = ko.half.split('{hour}')[1]?.slice(HOUR.length).trim() ?? '';
const [, MINUTE = ''] = ko.other.split('{minute}');
const PARTS = ko.parts.map(({ name }) => name).join('|');

/** Not a longer number, a clock with a colon, or the end of a span that begins with a bare number. */
const ALONE = '(?<![\\d:.])(?<!\\d\\s?[~\\u2013-]\\s?)';
/** The sign of an hour also begins the word for a span of hours, which ends with this. */
const SPAN = '\\uAC04';
const COUNTED = new RegExp(
  `${ALONE}(?:(?:${PARTS})\\s*)?(1[3-9]|2[0-3])${HOUR}(?!${SPAN})(?:\\s*([0-5]?\\d)${MINUTE}|\\s*(${HALF}))?`,
  'gu',
);

export const withSpokenHours = (text: string): string =>
  text.replace(COUNTED, (_whole, hour: string, minute?: string, half?: string) =>
    sayTime(`${hour}:${half ? '30' : (minute ?? '0').padStart(2, '0')}`, 'ko'),
  );
