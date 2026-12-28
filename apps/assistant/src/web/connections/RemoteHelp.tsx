/** Keep private review state local to the live tab. Never queue a request or replay a click. */
import { validBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { pointIn } from '../../shared/browser-point';
import type { TRemoteAnswer, TRemoteRequest } from '../../shared/remote-browser';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, TextArea } from '../ui';
import { BrowserPicture } from '../ui/BrowserPicture';

type TTask = Exclude<TRemoteRequest, { action: 'start' | 'stop' }>;
type TShot = Extract<TRemoteAnswer, { status: 'captured' }>;
type TAdvice = Extract<TRemoteAnswer, { status: 'advised' }>;
type TNotice = 'clicked' | 'stale' | 'closed' | 'limit' | 'busy' | 'unavailable' | 'uncertain';
const MAX_CHARS = 500;

interface IRemoteHelp {
  control: string;
  loading: boolean;
  expires: number;
  children: (paused: boolean) => ReactNode;
}

export function RemoteHelp({ control, loading, expires, children }: IRemoteHelp) {
  const labels = useWords(words);
  const t = labels.help;
  const { call } = useDesk();
  const [shot, setShot] = useState<TShot>();
  const [advice, setAdvice] = useState<TAdvice>();
  const [instruction, write] = useState('');
  const [decoded, setDecoded] = useState(false);
  const [pending, wait] = useState<TTask['action']>();
  const [notice, show] = useState<TNotice>();
  const current = useRef<AbortController>(undefined);
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = undefined;
    },
    [],
  );

  function resume(message?: TNotice) {
    current.current?.abort();
    current.current = undefined;
    wait(undefined);
    write('');
    setDecoded(false);
    setShot(undefined);
    setAdvice(undefined);
    show(message);
  }

  const point = shot && pointIn(advice?.point, shot.capture) ? advice.point : undefined;
  const canShare = decoded && instruction.trim().length > 0 && instruction.length <= MAX_CHARS;
  async function run(request: TTask) {
    if (current.current || performance.now() >= expires || notice === 'closed') return;
    const controller = new AbortController();
    current.current = controller;
    wait(request.action);
    show(undefined);
    // Once dispatched, a lost click response cannot tell us whether the page changed.
    const failure = request.action === 'click' ? 'uncertain' : 'unavailable';
    try {
      const result = await call('POST /remote-browser', {
        body: request,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(request.action === 'assist' ? 45_000 : 15_000),
        ]),
      });
      if (current.current !== controller || performance.now() >= expires) return;
      if (
        result.status === 'captured' &&
        request.action === 'snapshot' &&
        validBrowserCapture(result.capture) &&
        typeof result.frame === 'string' &&
        result.frame
      ) {
        setShot(result);
      } else if (
        result.status === 'advised' &&
        request.action === 'assist' &&
        typeof result.text === 'string' &&
        result.text.trim()
      ) {
        write('');
        setAdvice(result);
      } else if (result.status === 'clicked' && request.action === 'click') {
        resume('clicked');
      } else if (
        result.status === 'stale' ||
        result.status === 'closed' ||
        result.status === 'busy' ||
        result.status === 'limit'
      ) {
        resume(result.status);
      } else resume(failure);
    } catch {
      if (current.current === controller) resume(failure);
    } finally {
      if (current.current === controller) {
        current.current = undefined;
        wait(undefined);
      }
    }
  }

  const reviewing = !!shot || !!pending;
  return (
    <>
      <section className="remote-help" aria-label={t.title}>
        {notice ? <p role={notice === 'clicked' ? 'status' : 'alert'}>{t[notice]}</p> : null}
        {notice !== 'closed' &&
          (reviewing ? (
            <>
              <div className="remote-help-actions">
                <strong role="status">{pending ? t[pending] : t.title}</strong>
                <Button onClick={() => resume()} disabled={pending === 'click'}>
                  {t.resume}
                </Button>
              </div>
              {shot ? (
                <div className="remote-review-layout">
                  <BrowserPicture
                    capture={shot.capture}
                    alt={t.image}
                    marker={
                      point
                        ? {
                            point,
                            label: fill(t.mark, {
                              ...point,
                              width: shot.capture.width,
                              height: shot.capture.height,
                            }),
                          }
                        : undefined
                    }
                    decoded={(ok) => (ok ? setDecoded(true) : resume('unavailable'))}
                  />
                  <div className="remote-instructions">
                    {advice ? (
                      <>
                        <strong>{t.suggested}</strong>
                        <bdi>{advice.text}</bdi>
                        {point ? (
                          <>
                            <p>{t.caution}</p>
                            <Button
                              kind="main"
                              disabled={!!pending || !decoded}
                              onClick={() =>
                                void run({ action: 'click', control, frame: shot.frame })
                              }
                            >
                              {t.clickOnce}
                            </Button>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <p>{t.review}</p>
                        <TextArea
                          label={t.question}
                          rows={2}
                          value={instruction}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={!!pending}
                          maxLength={MAX_CHARS}
                          onChange={(e) => write(e.currentTarget.value)}
                        />
                        <Button
                          kind="main"
                          disabled={!!pending || !canShare}
                          onClick={() =>
                            void run({
                              action: 'assist',
                              control,
                              frame: shot.frame,
                              instruction: instruction.trim(),
                            })
                          }
                        >
                          {t.send}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="remote-help-actions">
              <p role="status">{loading ? labels.remote.loading : t.before}</p>
              <Button
                kind="main"
                onClick={() => void run({ action: 'snapshot', control })}
                disabled={loading}
              >
                {t.capture}
              </Button>
            </div>
          ))}
      </section>
      {children(reviewing || notice === 'closed')}
    </>
  );
}
