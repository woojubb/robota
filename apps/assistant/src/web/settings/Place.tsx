/** The language of the pages and the zone that every time of the person is counted in. */
import { useMemo } from 'react';

import { LOCALES, type TLocale } from '../../shared/contract';
import { clock, longTime } from '../app/times';
import { useNow, wallOf } from '../agenda/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/settings';
import { Button } from '../ui';
import { Choice, Select } from './controls';
import { Row } from './Row';
import { useSetting } from './use-setting';

/** A language under its own name, so that one finds it on a page one cannot read. */
const ownName = (locale: TLocale): string =>
  new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;

export function Language() {
  const { place: t } = useWords(words);
  const { profile, change, ...kept } = useSetting();
  return (
    <Row title={t.language} {...kept}>
      {() => (
        <Choice
          label={t.language}
          hideLabel
          options={LOCALES.map((value) => ({ value, text: ownName(value) }))}
          value={profile.locale}
          onChange={(locale) => change({ locale })}
        />
      )}
    </Row>
  );
}

const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
const placeOf = (zone: string): string =>
  zone
    .slice(zone.indexOf('/') + 1)
    .replaceAll('/', ', ')
    .replaceAll('_', ' ');

/** Every zone the browser knows and the two that matter here, by region. */
function zonesByRegion(...also: string[]): [region: string, zones: string[]][] {
  const regions = new Map<string, string[]>();
  for (const zone of [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone'), ...also])].sort()) {
    const region = zone.includes('/') ? zone.slice(0, zone.indexOf('/')) : zone;
    regions.set(region, [...(regions.get(region) ?? []), zone]);
  }
  return [...regions];
}

/** Two names can mean one clock; only a different time is worth a word. */
const sameClock = (one: string, other: string, now: number): boolean =>
  one === other ||
  clock(new Date(now).toISOString(), one) === clock(new Date(now).toISOString(), other);

export function Zone() {
  const { place: t } = useWords(words);
  const locale = useLocale();
  const now = useNow();
  const { profile, change, ...kept } = useSetting();
  const { zone } = profile;
  const here = browserZone();
  const regions = useMemo(() => zonesByRegion(zone, here), [zone, here]);
  const differs = !sameClock(zone, here, now);
  return (
    <Row
      title={t.zone}
      note={fill(t.zoneNote, { time: longTime(wallOf(now, zone).time, locale) })}
      {...kept}
      {...(differs
        ? {
            below: (
              <div className="setting-hint">
                <p>{fill(t.elsewhere, { zone: placeOf(here) })}</p>
                <Button onClick={() => change({ zone: here })}>
                  {fill(t.take, { zone: placeOf(here) })}
                </Button>
              </div>
            ),
          }
        : {})}
    >
      {() => (
        <Select
          label={t.zone}
          hideLabel
          value={zone}
          onChange={(event) => change({ zone: event.target.value })}
        >
          {regions.map(([region, zones]) => (
            <optgroup key={region} label={region}>
              {zones.map((one) => (
                <option key={one} value={one}>
                  {placeOf(one)}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      )}
    </Row>
  );
}
