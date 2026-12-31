/** The language of the pages and the zone that every time of the person is counted in. */
import { hereZone, placeOf, zonesByRegion } from '@robota-sdk/service-kit/web';
import { useMemo } from 'react';

import { LOCALES, type TLocale } from '../../shared/contract';
import { wallOf } from '../agenda/times';
import { useNow } from '../app/browser';
import { clock, longTime } from '../app/times';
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
  const here = hereZone();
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
              <div className="pd-notice setting-hint">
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
          {regions.map(([region, zones]) => {
            const options = zones.map((one) => (
              <option key={one} value={one}>
                {placeOf(one)}
              </option>
            ));
            return region ? (
              <optgroup key={region} label={region}>
                {options}
              </optgroup>
            ) : (
              options
            );
          })}
        </Select>
      )}
    </Row>
  );
}
