import { useMemo } from 'react';

import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Field } from '../../ui/kit';

/** The browser's own name for where it is. */
export const hereZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Every zone the browser knows and the one that is set, by region; a place is found by typing its name. */
function zonesByRegion(current: string): [region: string, zones: string[]][] {
  const zones = new Set(['UTC', ...Intl.supportedValuesOf('timeZone'), current]);
  const regions = new Map<string, string[]>();
  for (const zone of [...zones].sort()) {
    const region = zone.includes('/') ? zone.slice(0, zone.indexOf('/')) : '';
    regions.set(region, [...(regions.get(region) ?? []), zone]);
  }
  return [...regions];
}
const placeOf = (zone: string) =>
  zone
    .slice(zone.indexOf('/') + 1)
    .replaceAll('/', ', ')
    .replaceAll('_', ' ');

interface ITimeZoneProps {
  value: string;
  onChange: (zone: string) => void;
}

export function TimeZone({ value, onChange }: ITimeZoneProps) {
  const { t, locale } = useWords();
  const regions = useMemo(() => zonesByRegion(value), [value]);
  const time = new Date().toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: value,
  });
  return (
    <Field label={t('profile.timeZone')} hint={t('profile.timeZoneHint', { time })}>
      {(props) => (
        <div className="select">
          <select
            {...props}
            className="input"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          >
            {regions.map(([region, zones]) => {
              const options = zones.map((zone) => (
                <option key={zone} value={zone}>
                  {placeOf(zone)}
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
          </select>
          <Icon name="down" />
        </div>
      )}
    </Field>
  );
}
