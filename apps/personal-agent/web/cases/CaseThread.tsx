import { useCallback, useEffect, useRef, useState } from 'react';

import { CaseConnector } from './CaseConnector.js';
import { caseRequest } from './case-request.js';
import { Button, Notice, ViewFrame, errorText, when } from '../shell/ui.js';

import type { IPersonalApi } from '../shell/client.js';
import type { ICaseView, TCaseEventKind } from '../../src/cases/contract.js';

const REFRESH_MS = 3_000;

const EVENT_LABEL: Record<TCaseEventKind, string> = {
  observed: 'Noticed',
  noted: 'Noted',
  asked: 'Asked you',
  answered: 'You answered',
  closed: 'Closed',
};

/**
 * One case as a thread, oldest first: what the agent noticed and noted, the question it asked, the
 * person's answer and how it closed. A question still waiting is answered from the feed. Every text is
 * shown as written: what the agent noticed and noted came from what other people wrote, and a link in
 * it must not become clickable.
 */
export function CaseThread({
  api,
  caseId,
  onBack,
  backLabel = 'Back to feed',
}: {
  readonly api: IPersonalApi;
  readonly caseId: string;
  readonly onBack: () => void;
  readonly backLabel?: string;
}): React.ReactElement {
  const [thread, setThread] = useState<ICaseView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const requestNumber = useRef(0);
  const appliedRequest = useRef(0);
  const closedCases = useRef(new Set<string>());
  const generation = useRef(0);
  const active = useRef(false);
  const load = useCallback(async () => {
    const request = ++requestNumber.current;
    const started = generation.current;
    try {
      const next = await caseRequest((signal) => api.caseThread(caseId, signal));
      if (!active.current || started !== generation.current) return;
      if (next.id === caseId && next.state === 'closed') {
        closedCases.current.add(caseId);
        appliedRequest.current = Math.max(appliedRequest.current, request);
        setThread(next);
        setError(undefined);
        return;
      }
      if (request <= appliedRequest.current) return;
      appliedRequest.current = request;
      if (next.id === caseId && next.state === 'open' && closedCases.current.has(caseId)) return;
      setThread(next);
      setError(undefined);
    } catch (caught) {
      if (!active.current || started !== generation.current || request <= appliedRequest.current)
        return;
      appliedRequest.current = request;
      setError(errorText(caught));
    }
  }, [api, caseId]);
  useEffect(() => {
    active.current = true;
    generation.current += 1;
    setError(undefined);
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      active.current = false;
      generation.current += 1;
      requestNumber.current += 1;
      appliedRequest.current = requestNumber.current;
      clearInterval(timer);
    };
  }, [load]);
  const shown = thread?.id === caseId ? thread : undefined;
  return (
    <ViewFrame title="Case" actions={<Button onClick={onBack}>{backLabel}</Button>}>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {shown === undefined && error === undefined && <Notice>Loading…</Notice>}
      {shown !== undefined && (
        <article className="flex max-w-3xl flex-col gap-4 p-4">
          <header>
            <h2 className="text-[18px] font-semibold">{shown.title}</h2>
            <p className="text-[13px] text-muted-foreground">
              {error !== undefined ? 'Last known: ' : ''}
              {shown.state === 'open' ? 'Open' : 'Closed'} · opened {when(shown.createdAt)}
            </p>
          </header>
          {shown.state === 'open' && (
            <CaseConnector
              key={caseId}
              api={api}
              caseId={caseId}
              caseConfirmed={error === undefined}
            />
          )}
          <ol aria-label="History" className="flex flex-col gap-2">
            {shown.history.map((event, index) => (
              <li key={index} className="rounded-lg border border-border p-3 text-[13px]">
                <div className="text-muted-foreground">
                  {EVENT_LABEL[event.kind]} · {when(event.at)}
                </div>
                <p className="mt-1 whitespace-pre-wrap text-[14px]">{event.text}</p>
              </li>
            ))}
          </ol>
          {shown.question !== undefined && (
            <section aria-label="Waiting for you" className="rounded-lg border border-warning p-3">
              <p className="text-[13px] text-muted-foreground">Waiting for your answer</p>
              <p className="mt-1 whitespace-pre-wrap text-[14px] font-medium">
                {shown.question.text}
              </p>
              {shown.question.options.length > 0 && (
                <p className="mt-1 text-[13px]">{shown.question.options.join(' · ')}</p>
              )}
              <p className="mt-1 text-[12.5px] text-muted-foreground">Answer it from your feed.</p>
            </section>
          )}
        </article>
      )}
    </ViewFrame>
  );
}
