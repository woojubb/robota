/** A separate search the person submits directly. Its contents live only in this dialog. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';

import { LIMITS, TEMPORARY_SEARCH_TERMS, type IRoutes } from '../../shared/contract';
import { staticPath } from '../../shared/static-pages';
import { usePlace, type IPlace } from '../app/address';
import { failureOf } from '../app/client';
import { useDesk } from '../app/desk';
import { BRAVE_TERMS } from '../app/temporary-terms';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button, Dialog, Icon } from '../ui';
import { OutLink } from './Said';
import './temporary-search.css';

type TAnswer =
  | IRoutes['POST /temporary-search']['answer']
  | 'busy'
  | 'failed'
  | 'invalid'
  | 'person_daily_limit'
  | 'service_daily_limit';

function Panel({ close }: { close: () => void }) {
  const t = useWords(words).temporary;
  const locale = useLocale();
  const { call } = useDesk();
  const [query, setQuery] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [answer, setAnswer] = useState<TAnswer>();
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  function clearAnswer() {
    request.current?.abort();
    request.current = undefined;
    setAnswer(undefined);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!agreed || !text || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setAnswer('busy');
    try {
      const result = await call('POST /temporary-search', {
        body: { query: text, terms: TEMPORARY_SEARCH_TERMS },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setAnswer(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = failureOf(error);
      setAnswer(
        code === 'invalid' || code === 'person_daily_limit' || code === 'service_daily_limit'
          ? code
          : 'failed',
      );
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }

  return (
    <Dialog title={t.title} onClose={close}>
      <form
        role="search"
        className="temporary-search"
        autoComplete="off"
        onSubmit={(event) => void search(event)}
      >
        <p>{t.hint}</p>
        <input
          className="pd-input"
          type="search"
          data-first=""
          aria-label={t.label}
          placeholder={t.label}
          maxLength={LIMITS.temporarySearchChars}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            close();
          }}
          onChange={(event) => {
            clearAnswer();
            setQuery(event.target.value);
          }}
        />
        <p className="temporary-terms">
          <a href={staticPath('terms', locale)} target="_blank" rel="noopener noreferrer">
            {t.terms}
          </a>
          <a href={BRAVE_TERMS} target="_blank" rel="noopener noreferrer">
            {t.restrictions}
          </a>
        </p>
        <label>
          <input
            type="checkbox"
            required
            autoComplete="off"
            checked={agreed}
            onChange={(event) => {
              clearAnswer();
              setAgreed(event.target.checked);
            }}
          />
          {t.agree}
        </label>
        <p>{fill(t.limit, { count: LIMITS.temporarySearchesPerDay })}</p>
        <div className="temporary-actions">
          <Button
            type="submit"
            kind="main"
            disabled={!agreed || !query.trim() || answer === 'busy'}
          >
            {t.submit}
          </Button>
          <Button kind="quiet" onClick={close}>
            {t.close}
          </Button>
        </div>
      </form>
      {typeof answer === 'string' ? (
        <p role={answer === 'busy' ? 'status' : 'alert'}>{t[answer]}</p>
      ) : answer ? (
        <>
          <p role="status">
            {answer.results.length ? fill(t.found, { count: answer.results.length }) : t.empty}
          </p>
          <ol className="temporary-results">
            {answer.results.map(({ title, url, description }, index) => (
              <li key={index}>
                <OutLink href={url} name={title} />
                <p>
                  <bdi>{description}</bdi>
                </p>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </Dialog>
  );
}

export function TemporarySearch() {
  const t = useWords(words).temporary;
  const place = usePlace();
  const [openedAt, open] = useState<IPlace>();
  useEffect(() => {
    // Remove the dialog before the browser freezes this page for back/forward navigation.
    const hide = () => flushSync(() => open(undefined));
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, []);
  return (
    <>
      <Button kind="quiet" aria-haspopup="dialog" onClick={() => open(place)}>
        <Icon name="search" />
        {t.title}
      </Button>
      {openedAt === place ? <Panel close={() => open(undefined)} /> : null}
    </>
  );
}
