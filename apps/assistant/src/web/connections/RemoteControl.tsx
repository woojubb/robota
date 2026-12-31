/** The same live tab stays mounted through direct input, assisted navigation and still-image review. */
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';

import { REMOTE_MS, remoteAddress, remoteResourceHosts, viewerUrl } from '../../shared/remote-browser';
import { usePlace, type IPlace } from '../app/address';
import { useVisible } from '../app/browser';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Dialog } from '../ui';
import { RemoteHelp } from './RemoteHelp';
import './remote-control.css';

interface IRemote {
  url: URL;
  address: ReactNode;
  local: ReactNode;
}

type TProblem = 'busy' | 'unavailable' | 'limit' | 'uncertain';
type TStage =
  | 'review'
  | 'starting'
  | 'stopping'
  | TProblem
  | { viewer: string; expires: number; control: string };

/** Keep the signed URL solely on this short-lived frame, separate from chat and the page address. */
function Live({
  viewer,
  control,
  expires,
  origin,
  end,
}: {
  viewer: string;
  control: string;
  expires: number;
  origin: string;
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
  return (
    <div className="remote-live">
      <div className="remote-toolbar">
        <strong dir="ltr">{origin}</strong>
        <span role="timer" aria-label={t.remaining} dir="ltr">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
        <Button data-first="" kind="danger" onClick={end}>
          {t.end}
        </Button>
      </div>
      <RemoteHelp control={control} loading={loading} expires={expires}>
        {(paused, following) => (
          <iframe
            inert={paused}
            data-following={following ? '' : undefined}
            ref={frame}
            title={t.viewer}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin"
            onLoad={() => setLoading(false)}
          />
        )}
      </RemoteHelp>
    </div>
  );
}

function Session({ url, address, local, close }: IRemote & { close: () => void }) {
  const labels = useWords(words);
  const t = labels.remote;
  const { call } = useDesk();
  const resources = remoteResourceHosts(url);
  const [stage, setStage] = useState<TStage>('review');
  const active = useRef<string>(undefined);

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
    else close();
  }

  async function start() {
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
          ...(resources.length ? { resources } : {}),
        },
        signal: AbortSignal.timeout(25_000),
      });
      if (active.current !== control) {
        if (result.status === 'open') void stop(control);
        return;
      }
      if (result.status !== 'open') {
        active.current = undefined;
        setStage(
          result.status === 'busy' || result.status === 'limit' ? result.status : 'unavailable',
        );
        return;
      }
      const viewer = viewerUrl(result.viewer);
      const expires = began + Math.min(REMOTE_MS, result.remainingMs);
      if (!viewer || !Number.isSafeInteger(result.remainingMs) || expires <= performance.now()) {
        await end('unavailable');
        return;
      }
      setStage({ viewer, expires, control });
    } catch {
      // A lost reply does not prove that a new browser was never opened.
      if (active.current === control) await end('unavailable');
    }
  }

  function dismiss() {
    if (active.current) void end();
    else if (stage !== 'stopping') close();
  }

  return (
    <Dialog title={t.title} onClose={dismiss}>
      {typeof stage === 'object' ? (
        <Live {...stage} origin={url.origin} end={() => void end()} />
      ) : (
        <div className="visit-review remote-review">
          {address}
          {stage === 'review' ? (
            <>
              {resources.length ? (
                <>
                  <p>{t.fresh}</p>
                  <div className="remote-resources">
                    <p>{t.resources}</p>
                    <ul role="list" dir="ltr">
                      {resources.map((host) => (
                        <li key={host}>{host}</li>
                      ))}
                    </ul>
                    <p>{t.originOnly}</p>
                  </div>
                </>
              ) : (
                <p>{t.separate}</p>
              )}
              <p>{t.privacy}</p>
              <p>{t.safety}</p>
              <div className="actions">
                <Button kind="main" onClick={() => void start()}>
                  {t.start}
                </Button>
                <Button onClick={close}>{labels.cancel}</Button>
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
              <p role="alert">{t[stage]}</p>
              <div className="actions">
                {local}
                <Button onClick={close}>{t.close}</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function RemoteControl(props: IRemote) {
  const t = useWords(words).remote;
  const place = usePlace();
  const visible = useVisible();
  const { person } = useDesk();
  const [review, setReview] = useState<{ place: IPlace; person: string; url: string }>();
  const opened =
    review?.place === place && review.person === person && review.url === props.url.href;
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
  if (!visible || !remoteAddress(props.url.href)) return null;
  return (
    <>
      <Button
        aria-haspopup="dialog"
        onClick={() => setReview({ place, person, url: props.url.href })}
      >
        {t.control}
      </Button>
      {opened ? (
        <Session
          {...props}
          close={() => setReview((current) => (current === review ? undefined : current))}
        />
      ) : null}
    </>
  );
}
