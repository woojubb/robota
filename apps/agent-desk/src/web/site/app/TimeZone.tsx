import { placeOf, zonesByRegion } from '@robota-sdk/service-kit/web';
import { useMemo } from 'react';

import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Field } from '../../ui/kit';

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
