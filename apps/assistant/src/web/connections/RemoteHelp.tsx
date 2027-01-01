/** Keep private review state local to the live tab. Never queue a request or replay a click. */
import { validBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';
import { Action } from '@robota-sdk/product-design';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { pointIn } from '../../shared/browser-point';
import type { TRemoteAnswer, TRemoteRequest } from '../../shared/remote-browser';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Icon, TextArea } from '../ui';
import { BrowserPicture } from '../ui/BrowserPicture';
import { RemoteTask } from './RemoteTask';
import { ViewerPanel } from './ViewerPanel';

type TTask = Extract<TRemoteRequest, { action: 'snapshot' | 'assist' | 'click' }>;
type TShot = Extract<TRemoteAnswer, { status: 'captured' }>;
type TAdvice = Extract<TRemoteAnswer, { status: 'advised' }>;
type TNotice =
  | 'clicked'
  | 'stale'
  | 'closed'
  | 'limit'
  | 'busy'
  | 'unavailable'
  | 'captureUncertain'
  | 'uncertain';
const MAX_CHARS = 500;

interface IRemoteHelp {
  control: string;
  loading: boolean;
  expires: number;
  children: (paused: boolean, following: boolean) => ReactNode;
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
  const [following, follow] = useState(false);
  const current = useRef<AbortController>(undefined);
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = undefined;
    },
    [],
  );

  function reset(message?: TNotice) {
    current.current?.abort();
    current.current = undefined;
    wait(undefined);
    write('');
    setDecoded(false);
    setShot(undefined);
    setAdvice(undefined);
    show(message);
  }

  // A timeout cannot cancel work that may already be running in the remote browser.
  // Keep its live input inaccessible until the person ends that particular session.
  const locked = notice === 'closed' || notice === 'captureUncertain' || notice === 'uncertain';
  const touchingTab = pending === 'snapshot' || pending === 'click';
  const point = shot && pointIn(advice?.point, shot.capture) ? advice.point : undefined;
  const canShare = decoded && instruction.trim().length > 0 && instruction.length <= MAX_CHARS;
  async function run(request: TTask) {
    if (current.current || performance.now() >= expires || locked || following) return;
    const controller = new AbortController();
    current.current = controller;
    // Make the viewer inert before starting a capture, even on a fast response.
    flushSync(() => {
      wait(request.action);
      show(undefined);
    });
    if (current.current !== controller) return;
    const failure =
      request.action === 'click'
        ? 'uncertain'
        : request.action === 'snapshot'
          ? 'captureUncertain'
          : 'unavailable';
    const timer = window.setTimeout(
      () => {
        if (current.current === controller) reset(failure);
      },
      request.action === 'assist' ? 45_000 : 15_000,
    );
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    try {
      const result = await call('POST /remote-browser', {
        body: request,
        signal: controller.signal,
      });
      if (current.current !== controller) return;
      if (performance.now() >= expires) {
        reset('closed');
        return;
      }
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
        reset('clicked');
      } else if (
        result.status === 'stale' ||
        result.status === 'closed' ||
        result.status === 'busy' ||
        result.status === 'limit'
      ) {
        reset(result.status);
      } else reset(failure);
    } catch {
      if (current.current === controller) reset(failure);
    } finally {
      clearTimeout(timer);
      if (current.current === controller) {
        current.current = undefined;
        wait(undefined);
      }
    }
  }

  const reviewing = !!shot || !!pending;
  return (
    <>
      <ViewerPanel
        title={reviewing ? t.title : labels.task.title}
        stage={pending ?? notice ?? (advice ? 'advice' : following ? 'following' : undefined)}
      >
        {notice ? <p role={notice === 'clicked' ? 'status' : 'alert'}>{t[notice]}</p> : null}
        {!locked &&
          (reviewing ? (
            <>
              <div className="remote-review-actions">
                {pending ? <strong role="status">{t[pending]}</strong> : null}
                {!touchingTab ? <Button onClick={() => reset()}>{t.resume}</Button> : null}
              </div>
              {shot && !touchingTab ? (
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
                    decoded={(ok) => {
                      if (!current.current) {
                        if (ok) setDecoded(true);
                        else reset('unavailable');
                      }
                    }}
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
            <RemoteTask
              control={control}
              expires={expires}
              loading={loading}
              lock={(active) => {
                show(undefined);
                follow(active);
              }}
            >
              <Action
                label={t.capture}
                size="lg"
                icon={<Icon name="screen" />}
                onClick={() => void run({ action: 'snapshot', control })}
                isDisabled={loading}
              />
            </RemoteTask>
          ))}
      </ViewerPanel>
      {children(reviewing || locked || following, following)}
    </>
  );
}
