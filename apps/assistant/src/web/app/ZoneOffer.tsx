/** Somebody who travels is asked whether the assistant should keep the time of the new place. */
import { hereZone } from '@robota-sdk/service-kit/web';
import { useState } from 'react';

import type { TLocale } from '../../shared/contract';
import { words } from '../messages/app';
import { Button } from '../ui';
import { useNow } from './browser';
import { useDesk } from './desk';
import { clock, dateOf } from './times';
import { fill, useLocale, useWords } from './words';

const nameOf = (zone: string, now: number, locale: TLocale): string =>
  new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: 'longGeneric' })
    .formatToParts(now)
    .find(({ type }) => type === 'timeZoneName')?.value ?? zone;

/** Two names for the same time of day are no difference to a person. */
const tellSameTime = (one: string, other: string, now: number): boolean => {
  const at = new Date(now).toISOString();
  return clock(at, one) === clock(at, other) && dateOf(at, one) === dateOf(at, other);
};

export function ZoneOffer() {
  const t = useWords(words).zone;
  const locale = useLocale();
  const now = useNow();
  const { profile, kept, call, refresh } = useDesk();
  const here = hereZone();
  const [left, setLeft] = useState(() => kept.read().zoneLeft);
  const [failed, setFailed] = useState(false);
  if (!here || left === here || tellSameTime(here, profile.zone, now)) return null;

  async function change() {
    setFailed(false);
    try {
      await call('PATCH /profile', { body: { zone: here } });
      refresh();
    } catch {
      setFailed(true);
    }
  }
  function leave() {
    setLeft(here);
    kept.change((was) => ({ ...was, zoneLeft: here }));
  }

  return (
    <div className="pd-notice offer">
      <p>
        {fill(t.text, {
          here: nameOf(here, now, locale),
          kept: nameOf(profile.zone, now, locale),
        })}
      </p>
      <Button onClick={change}>{t.change}</Button>
      <Button kind="quiet" onClick={leave}>
        {t.keep}
      </Button>
      {failed ? <p role="alert">{t.failed}</p> : null}
    </div>
  );
}
