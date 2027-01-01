/** The same live tab stays mounted through direct input, assisted navigation and still-image review. */
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';

import { readingURL } from '../../shared/requested-site';
import {
  REMOTE_MS,
  REMOTE_STARTS_PER_DAY,
  remoteAddress,
  viewerUrl,
  readingSelection,
  type TReadingSelection,
} from '../../shared/remote-browser';
import { usePlace, type IPlace } from '../app/address';
import { useVisible } from '../app/browser';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Dialog, Icon } from '../ui';
import {
  ReadingActions,
  ReadingHelp,
  type TReading,
  type IReading,
  type IReadingChoice,
  type TReadingStart,
} from './ReadingHelp';
import { RemoteHelp } from './RemoteHelp';
import './remote-control.css';

interface IRemote {
  url: URL;
  address: ReactNode;
  local: ReactNode;
  reading?: TReading;
  choice?: IReadingChoice;
}

type TProblem =
  'busy' | 'unavailable' | 'limit' | 'personLimit' | 'serviceLimit' | 'uncertain' | 'dateExpired';
type TStage =
  | 'review'
  | 'starting'
  | 'stopping'
  | TProblem
  | { viewer: string; expires: number; control: string; prefill?: TReadingSelection };

/** Keep the signed URL solely on this short-lived frame, separate from chat and the page address. */
function Live({
  viewer,
  control,
  expires,
  origin,
  reading,
  end,
}: {
  viewer: string;
  control: string;
  expires: number;
  origin: string;
  reading?: IReading;
  end: () => void;
}) {
  const t = useWords(words).remote;
  const frame = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = useState(true);
  const left = () => Math.max(0, Math.ceil((expires - performance.now()) / 1000));
  const [seconds, show] = useState(left);
  const expire = useEffectEvent(end);
  useLayoutEffect(() => {
    const el = frame.current;
    // Mount one browsing context per launch and clear the signed URL before removing it.
    el?.setAttribute('src', viewer);
    return () => el?.removeAttribute('src');
  }, [viewer]);
  useEffect(() => {
    const interval = window.setInterval(() => show(left()), 1000);
    const timeout = window.setTimeout(expire, Math.max(0, expires - performance.now()));
    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [expires]);

  const viewerFrame = (paused: boolean, following: boolean) => (
    <iframe
      inert={paused}
      data-following={following ? '' : undefined}
      ref={frame}
      title={t.viewer}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin"
      onLoad={() => setLoading(false)}
    />
  );
  return (
    <div className="remote-live">
      <div className="remote-toolbar">
        <Icon name="globe" />
        <strong aria-hidden="true">{t.title}</strong>
        <div className="remote-origin">
          <span>{t.startingSite}</span>
          <bdi dir="ltr" title={origin}>
            {origin}
          </bdi>
        </div>
        <span
          role="timer"
          aria-label={t.remaining}
          dir="ltr"
          data-ending={seconds <= 30 ? '' : undefined}
        >
          <Icon name="clock" />
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
        <Button data-first="" kind="danger" onClick={end}>
          <Icon name="power" />
          {t.end}
        </Button>
      </div>
      {reading ? (
        <ReadingHelp {...reading} control={control} loading={loading} expires={expires}>
          {viewerFrame}
        </ReadingHelp>
      ) : (
        <RemoteHelp control={control} loading={loading} expires={expires}>
          {viewerFrame}
        </RemoteHelp>
      )}
    </div>
  );
}

interface ISession extends IRemote {
  launch: Ref<TReadingStart>;
  retireDate(): void;
  close(answer?: string): void;
}

function Session({ url, address, local, reading, close, launch, retireDate }: ISession) {
  const labels = useWords(words);
  const t = labels.remote;
  const { call } = useDesk();
  const [stage, setStage] = useState<TStage>('review');
  const active = useRef<string>(undefined);
  const [answer, remember] = useState('');

  async function stop(control: string): Promise<boolean> {
    try {
      const result = await call('POST /remote-browser', {
        body: { action: 'stop', control },
        signal: AbortSignal.timeout(8_000),
      });
      return result.status === 'closed';
    } catch {
      return false;
    }
  }

  useLayoutEffect(
    () => () => {
      const previous = active.current;
      active.current = undefined;
      if (previous) void stop(previous);
    },
    [],
  );

  async function end(after?: TProblem) {
    const control = active.current;
    if (!control) return;
    active.current = undefined;
    setStage('stopping');
    // Keep the session identifier out of the next launch even if its stop response is lost.
    if (!(await stop(control))) setStage('uncertain');
    else if (after) setStage(after);
    else close(answer);
  }

  const start: TReadingStart = async (ref) => {
    if (active.current || stage !== 'review') return;
    const began = performance.now();
    const control = crypto.randomUUID();
    active.current = control;
    setStage('starting');
    try {
      const result = await call('POST /remote-browser', {
        body: {
          action: 'start',
          url: url.href,
          control,
          network: 'web',
          ...(ref ? { readingAt: ref.readingAt, readingId: ref.readingId } : {}),
          ...(ref?.readingGender ? { readingGender: ref.readingGender } : {}),
        },
        signal: AbortSignal.timeout(25_000),
      });
      if (active.current !== control) {
        if (result.status === 'open') void stop(control);
        return;
      }
      if (result.status !== 'open') {
        active.current = undefined;
        if (ref && result.status === 'closed') {
          retireDate();
          setStage('dateExpired');
          return;
        }
        if (result.status === 'limit') {
          if (result.scope === 'person') return setStage('personLimit');
          if (result.scope === 'service') return setStage('serviceLimit');
          return setStage('limit');
        }
        setStage(result.status === 'busy' ? 'busy' : 'unavailable');
        return;
      }
      const viewer = viewerUrl(result.viewer);
      const expires = began + Math.min(REMOTE_MS, result.remainingMs);
      if (!viewer || !Number.isSafeInteger(result.remainingMs) || expires <= performance.now()) {
        await end('unavailable');
        return;
      }
      setStage({
        viewer,
        expires,
        control,
        ...(ref ? { prefill: readingSelection(result.prefill) } : {}),
      });
    } catch {
      // A lost reply does not prove that a new browser was never opened.
      if (active.current === control) await end('unavailable');
    }
  };

  useImperativeHandle(launch, () => start);

  function dismiss() {
    if (active.current) void end();
    else if (stage !== 'stopping') close();
  }

  return (
    <Dialog title={t.title} onClose={dismiss}>
      {typeof stage === 'object' ? (
        <Live
          {...stage}
          origin={url.origin}
          end={() => void end()}
          {...(reading
            ? { reading: { focus: reading, answer, remember, prefill: stage.prefill } }
            : {})}
        />
      ) : (
        <div className="visit-review remote-review">
          {address}
          {stage === 'review' ? (
            <>
              <p>{t.fresh}</p>
              <p>{t.web}</p>
              <p>{t.originOnly}</p>
              <p>{t.privacy}</p>
              <p>{t.safety}</p>
              <div className="actions">
                <Button kind="main" onClick={() => void start()}>
                  {t.start}
                </Button>
                <Button onClick={() => close()}>{labels.cancel}</Button>
              </div>
            </>
          ) : stage === 'starting' || stage === 'stopping' ? (
            <>
              <p role="status">{t[stage]}</p>
              <Button onClick={dismiss} disabled={stage === 'stopping'}>
                {t.end}
              </Button>
            </>
          ) : (
            <>
              <p role="alert">
                {stage === 'personLimit'
                  ? fill(t.personLimit, { count: REMOTE_STARTS_PER_DAY })
                  : t[stage]}
              </p>
              <div className="actions">
                {local}
                <Button onClick={() => close()}>{t.close}</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

interface IReview {
  place: IPlace;
  person: string;
  url: string;
  reading?: TReading;
  answer?: string;
}

export function RemoteControl(props: IRemote) {
  const t = useWords(words).remote;
  const place = usePlace();
  const visible = useVisible();
  const { person } = useDesk();
  const [review, setReview] = useState<IReview>();
  const [retired, retireDate] = useState(false);
  const launch = useRef<TReadingStart>(null);
  const { reading, url } = props;
  const opened =
    review?.place === place &&
    review.person === person &&
    review.url === url.href &&
    review.reading === reading;
  useEffect(() => {
    if (!review) return;
    if (!visible || !opened) {
      setReview(undefined);
      return;
    }
    const hide = () => flushSync(() => setReview(undefined));
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, [review, visible, opened]);
  if (!visible || !remoteAddress(url.href) || (reading && url.href !== readingURL().href))
    return null;
  const prepare = () =>
    setReview({ place, person, url: url.href, ...(reading ? { reading } : {}) });
  return (
    <>
      {reading ? (
        <div className="reading-launch">
          <strong dir="ltr">
            {url.hostname} · {url.searchParams.get('query')}
          </strong>
          <ReadingActions
            choice={retired ? undefined : props.choice}
            start={(ref) => {
              // Only this click can start a session. Restoring history never sends a date.
              if (opened && !review.answer) return;
              flushSync(prepare);
              launch.current?.(ref);
            }}
          />
          {opened && review.answer ? (
            <div className="reading-answer" role="status">
              <strong>{t.readingResult}</strong>
              <bdi>{review.answer}</bdi>
            </div>
          ) : null}
        </div>
      ) : (
        <Button aria-haspopup="dialog" onClick={prepare}>
          {t.control}
        </Button>
      )}
      {opened && !review.answer ? (
        <Session
          {...props}
          launch={launch}
          retireDate={() => retireDate(true)}
          close={(answer) =>
            setReview((current) =>
              current !== review ? current : answer ? { ...review, answer } : undefined,
            )
          }
        />
      ) : null}
    </>
  );
}
