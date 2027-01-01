/** A task stays in this viewer. Only a fresh progress ticket can trigger another screen check. */
import { Action } from '@robota-sdk/product-design';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { UUID } from '../../shared/remote-browser';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Icon, TextField } from '../ui';

interface ITask {
  control: string;
  expires: number;
  loading: boolean;
  lock: (active: boolean) => void;
  children: ReactNode;
}
interface IRun {
  id: string;
  controller: AbortController;
  tickets: Set<string>;
  timer?: number;
  pausing?: boolean;
}
type TReport = {
  status:
    'working' | 'pausing' | 'manual' | 'done' | 'paused' | 'interrupted' | 'uncertain' | 'limit';
  text?: string;
};

export function RemoteTask({ control, expires, loading, lock, children }: ITask) {
  const { call } = useDesk();
  const labels = useWords(words);
  const t = labels.task;
  const notice = useId();
  const [goal, write] = useState('');
  const [report, show] = useState<TReport>();
  const current = useRef<IRun>(undefined);
  const instruction = goal.trim();

  useLayoutEffect(
    () => () => {
      const active = current.current;
      current.current = undefined;
      clearTimeout(active?.timer);
      active?.controller.abort();
    },
    [],
  );

  function finish(run: IRun, next: TReport) {
    if (current.current !== run) return;
    clearTimeout(run.timer);
    current.current = undefined;
    if (next.status === 'done') write('');
    show(next);
    lock(next.status === 'uncertain');
  }

  // Aborting the request alone would leave its action in flight. Wait for the server to
  // revoke this run, even when the first observation request has not reached it yet.
  async function pause(run: IRun, reason: 'paused' | 'interrupted') {
    if (current.current !== run || run.pausing) return;
    run.pausing = true;
    clearTimeout(run.timer);
    show({ status: 'pausing' });
    const uncertain = () => finish(run, { status: 'uncertain' });
    run.timer = window.setTimeout(uncertain, 15_000);
    try {
      const result = await call('POST /remote-browser', {
        body: { action: 'pause', control, run: run.id },
        signal: run.controller.signal,
      });
      if (result.status === 'paused' && performance.now() < expires)
        finish(run, { status: reason });
      else uncertain();
    } catch {
      uncertain();
    }
  }

  async function advance(run: IRun, ticket?: string) {
    const active = () => current.current === run && !run.pausing;
    if (!active()) return;
    const interrupt = () => void pause(run, 'interrupted');
    if (performance.now() >= expires || document.visibilityState === 'hidden') return interrupt();
    run.timer = window.setTimeout(interrupt, 50_000);
    try {
      const result = await call('POST /remote-browser', {
        body: ticket
          ? { action: 'step', control, run: run.id, ticket }
          : { action: 'auto', control, run: run.id, instruction },
        signal: run.controller.signal,
      });
      if (!active()) return;
      clearTimeout(run.timer);
      if (performance.now() >= expires) return interrupt();
      if (result.status === 'limit' || result.status === 'unavailable')
        return finish(run, { status: result.status === 'limit' ? 'limit' : 'interrupted' });
      if (result.status === 'manual' && result.text === undefined)
        return finish(run, { status: 'manual' });
      if (
        result.status !== 'refreshing' &&
        (!('text' in result) || typeof result.text !== 'string' || !result.text.trim())
      )
        return interrupt();
      if (result.status === 'done' || result.status === 'manual')
        return finish(run, { status: result.status, text: result.text });
      if (
        (result.status !== 'progress' && result.status !== 'refreshing') ||
        typeof result.ticket !== 'string' ||
        !UUID.test(result.ticket) ||
        run.tickets.has(result.ticket)
      )
        return interrupt();
      run.tickets.add(result.ticket);
      show({
        status: 'working',
        text: result.status === 'refreshing' ? t.refreshing : result.text,
      });
      // Give navigation a rendering turn and leave time to intervene between actions.
      run.timer = window.setTimeout(() => void advance(run, result.ticket), 500);
    } catch {
      if (active()) interrupt();
    }
  }

  function start() {
    if (current.current || !instruction || loading || performance.now() >= expires) return;
    const run: IRun = {
      id: crypto.randomUUID(),
      controller: new AbortController(),
      tickets: new Set(),
    };
    current.current = run;
    flushSync(() => {
      lock(true);
      show({ status: 'working' });
    });
    void advance(run);
  }

  const working = report?.status === 'working' || report?.status === 'pausing';
  const resume = report?.status === 'manual' || report?.status === 'paused';
  if (report?.status === 'uncertain') return <p role="alert">{t.uncertain}</p>;
  return (
    <>
      {report ? (
        <div className="remote-help-actions">
          {working ? (
            <Button
              kind="main"
              disabled={report.status === 'pausing'}
              onClick={() => {
                if (current.current) void pause(current.current, 'paused');
              }}
            >
              {t.takeOver}
            </Button>
          ) : null}
          <div
            className="remote-report"
            role={report.status === 'interrupted' ? 'alert' : 'status'}
          >
            <strong>{report.status === 'limit' ? labels.help.limit : t[report.status]}</strong>
            {report.text ? <bdi>{report.text}</bdi> : null}
          </div>
        </div>
      ) : null}
      {!working && (
        <div className="remote-task">
          <TextField
            label={t.goal}
            placeholder={t.example}
            value={goal}
            maxLength={500}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => write(event.currentTarget.value)}
          />
          <p id={notice}>{loading ? labels.remote.loading : t.notice}</p>
          <Action
            variant="primary"
            size="lg"
            label={resume ? t.resume : t.start}
            icon={<Icon name="send" />}
            aria-describedby={notice}
            isDisabled={!instruction || loading}
            onClick={start}
          />
          {children}
        </div>
      )}
    </>
  );
}
