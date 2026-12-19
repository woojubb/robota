/** When the assistant speaks by itself: the mail for what was missed, the briefing and the quiet hours. */
import { longTime } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/settings';
import { Switch } from '../ui';
import { Select } from './controls';
import { Row } from './Row';
import { useSetting } from './use-setting';

const HALF_HOURS = Array.from(
  { length: 48 },
  (_, index) => `${String(index >> 1).padStart(2, '0')}:${index % 2 ? '30' : '00'}`,
);

/** A time of day, by the half hour, and the one that is set when it is another. */
function TimeOfDay({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (time: string) => void;
}) {
  const locale = useLocale();
  const times = HALF_HOURS.includes(value) ? HALF_HOURS : [...HALF_HOURS, value].sort();
  return (
    <Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {times.map((time) => (
        <option key={time} value={time}>
          {longTime(time, locale)}
        </option>
      ))}
    </Select>
  );
}

export function MissedByMail() {
  const { first: t } = useWords(words);
  const { profile, change, ...kept } = useSetting();
  const on = profile.mailReminders;
  return (
    <Row
      title={t.mail}
      note={on ? fill(t.mailNote, { email: profile.email }) : t.mailOffNote}
      {...kept}
    >
      {(label) => (
        <Switch
          on={on}
          labelledBy={label}
          onChange={(mailReminders) => change({ mailReminders })}
        />
      )}
    </Row>
  );
}

export function Briefing() {
  const { first: t } = useWords(words);
  const locale = useLocale();
  const { profile, change, ...kept } = useSetting();
  const { on, at } = profile.briefing;
  return (
    <Row
      title={t.briefing}
      note={on ? fill(t.daily, { at: longTime(at, locale) }) : t.briefingOff}
      {...kept}
      {...(on
        ? {
            below: (
              <TimeOfDay
                label={t.briefingAt}
                value={at}
                onChange={(time) => change({ briefing: { on, at: time } })}
              />
            ),
          }
        : {})}
    >
      {(label) => (
        <Switch
          on={on}
          labelledBy={label}
          onChange={(turned) => change({ briefing: { on: turned, at } })}
        />
      )}
    </Row>
  );
}

export function QuietHours() {
  const { first: t } = useWords(words);
  const locale = useLocale();
  const { profile, change, ...kept } = useSetting();
  const { quiet } = profile;
  const hours = fill(t.quietHours, {
    from: longTime(quiet.from, locale),
    to: longTime(quiet.to, locale),
  });
  return (
    <Row
      title={t.quiet}
      note={quiet.on ? `${hours}. ${t.quietNote}` : t.quietOff}
      {...kept}
      {...(quiet.on
        ? {
            below: (
              <>
                <TimeOfDay
                  label={t.quietFrom}
                  value={quiet.from}
                  onChange={(from) => change({ quiet: { ...quiet, from } })}
                />
                <TimeOfDay
                  label={t.quietTo}
                  value={quiet.to}
                  onChange={(to) => change({ quiet: { ...quiet, to } })}
                />
              </>
            ),
          }
        : {})}
    >
      {(label) => (
        <Switch
          on={quiet.on}
          labelledBy={label}
          onChange={(on) => change({ quiet: { ...quiet, on } })}
        />
      )}
    </Row>
  );
}
