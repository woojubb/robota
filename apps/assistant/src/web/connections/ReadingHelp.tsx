/** A person chooses a single visible result. Selecting a date never requests a screen capture. */
import { Action } from '@robota-sdk/product-design';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import type { TReadingSelection, TRemoteRequest } from '../../shared/remote-browser';
import { readingRange, type IReadingBirth } from '../../shared/requested-site';
import { useDesk } from '../app/desk';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Icon } from '../ui';
import { ViewerPanel } from './ViewerPanel';

export type TReading = Extract<TRemoteRequest, { action: 'interpret' }>['focus'];
type TNotice =
  | 'incomplete'
  | 'rejected'
  | 'model'
  | 'pending'
  | 'closed'
  | 'noResult'
  | 'busy'
  | 'unavailable'
  | 'limit'
  | 'uncertain';

export interface IReadingChoice extends IReadingBirth {
  readingAt: number;
  readingId: string;
  expires: number;
}

type TChoice = Pick<IReadingChoice, 'readingAt' | 'readingId'> &
  Pick<Extract<TRemoteRequest, { action: 'start' }>, 'readingGender'>;
export type TReadingStart = (ref?: TChoice) => void;

export function ReadingActions({
  choice,
  start,
}: {
  choice: IReadingChoice | undefined;
  start: TReadingStart;
}) {
  const t = useWords(words).remote;
  const notice = useId();
  const consent = useId();
  const preview = useId();
  const [expired, setExpired] = useState(false);
  const expires = choice?.expires;
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  const offer = choice && !expired && choice.expires > Date.now() ? choice : undefined;
  const describedBy = [preview, notice, consent].join(' ');
  function select(gender?: IReadingChoice['gender']) {
    // A sleeping tab may have missed the expiry timer.
    if (!offer || offer.expires <= Date.now()) return setExpired(true);
    start({
      readingAt: offer.readingAt,
      readingId: offer.readingId,
      ...(gender ? { readingGender: gender } : {}),
    });
  }
  return (
    <>
      {offer ? (
        <strong id={preview} dir="ltr">
          {fill(t.birthPreview, {
            date: offer.date,
            time: offer.slot === undefined ? t.unknownTime : readingRange(offer.slot),
          })}
        </strong>
      ) : null}
      <small id={notice}>{t.readingNotice}</small>
      {offer ? <small id={consent}>{t.selectNotice}</small> : null}
      <div className="actions">
        {offer &&
          (['male', 'female'] as const).map((gender) =>
            !offer.gender || offer.gender === gender ? (
              <Button
                key={gender}
                aria-haspopup="dialog"
                aria-describedby={describedBy}
                kind="main"
                onClick={() => select(gender)}
              >
                {t[gender]}
              </Button>
            ) : null,
          )}
        {offer && !offer.gender && offer.slot === undefined ? (
          <Button aria-haspopup="dialog" aria-describedby={describedBy} onClick={() => select()}>
            {fill(t.selectDate, { date: offer.date })}
          </Button>
        ) : null}
        <Button
          aria-haspopup="dialog"
          aria-describedby={notice}
          kind={offer ? 'plain' : 'main'}
          onClick={() => start()}
        >
          {offer ? t.manualDate : t.readingStart}
        </Button>
      </div>
    </>
  );
}

export interface IReading {
  focus: TReading;
  prefill: TReadingSelection | undefined;
  answer: string;
  remember(text: string): void;
}

interface IReadingHelp extends IReading {
  control: string;
  loading: boolean;
  expires: number;
  children: (locked: boolean, visible: boolean) => ReactNode;
}

export function ReadingHelp({
  control,
  focus,
  prefill,
  loading,
  expires,
  answer,
  remember,
  children,
}: IReadingHelp) {
  const locale = useLocale();
  const share = useId();
  const { remote: t, help } = useWords(words);
  const { call } = useDesk();
  const [notice, setNotice] = useState<TNotice>();
  const current = useRef<AbortController>(undefined);
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = undefined;
    },
    [],
  );

  // A lost reply can leave a capture in flight. Keep the page visible but prevent further input.
  const locked = notice === 'pending' || notice === 'closed' || notice === 'uncertain';
  const disabled = loading || locked || notice === 'limit';
  async function read() {
    if (disabled || current.current || performance.now() >= expires) return;
    const request = new AbortController();
    current.current = request;
    flushSync(() => {
      remember('');
      setNotice('pending');
    });
    if (current.current !== request) return;
    const active = () => current.current === request && performance.now() < expires;
    const timer = setTimeout(() => {
      if (active()) setNotice('uncertain');
      request.abort();
    }, 45_000);
    request.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    try {
      const result = await call('POST /remote-browser', {
        body: { action: 'interpret', control, focus, locale, ticket: crypto.randomUUID() },
        signal: request.signal,
      });
      if (!active() || request.signal.aborted) return;
      const { status } = result;
      if (status === 'interpreted' && typeof result.text === 'string' && result.text.trim()) {
        remember(result.text.trim());
        setNotice(undefined);
      } else if (status === 'unavailable') {
        const { reason } = result;
        setNotice(
          reason === 'incomplete' || reason === 'rejected' || reason === 'model'
            ? reason
            : 'unavailable',
        );
      } else if (
        status === 'noResult' ||
        status === 'limit' ||
        status === 'closed' ||
        status === 'busy'
      ) {
        setNotice(status);
      } else {
        setNotice('uncertain');
      }
    } catch {
      if (active()) setNotice('uncertain');
    } finally {
      clearTimeout(timer);
      if (current.current === request) current.current = undefined;
    }
  }
  const selection = {
    filled: t.dateSelected,
    manual: t.dateManual,
    loading: t.dateLoading,
    changed: t.dateChanged,
    unconfirmed: t.dateUnconfirmed,
    unavailable: t.dateUnavailable,
  } satisfies Record<TReadingSelection, string>;
  const messages = {
    pending: help.assist,
    noResult: t.noResult,
    incomplete: t.readingIncomplete,
    rejected: t.readingRejected,
    model: t.readingFailed,
    uncertain: help.captureUncertain,
    busy: help.busy,
    unavailable: help.unavailable,
    limit: help.limit,
    closed: help.closed,
  };
  return (
    <>
      <ViewerPanel title={focus === 'love' ? t.loveTitle : t.dailyTitle} stage={notice}>
        {notice ? <p role={notice === 'pending' ? 'status' : 'alert'}>{messages[notice]}</p> : null}
        {prefill && !notice && !answer ? <p role="status">{selection[prefill]}</p> : null}
        {answer ? (
          <div role="status" className="reading-answer">
            <strong>{t.readingResult}</strong>
            <bdi>{answer}</bdi>
          </div>
        ) : null}
        <div className="remote-share">
          <p id={share}>{t.readingShare}</p>
          <Action
            variant="primary"
            icon={<Icon name="talk" />}
            label={focus === 'love' ? t.readLove : t.readDaily}
            aria-describedby={share}
            size="lg"
            isDisabled={disabled}
            onClick={() => void read()}
          />
        </div>
      </ViewerPanel>
      {children(locked, true)}
    </>
  );
}
