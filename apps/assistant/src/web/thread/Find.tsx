import { Action } from '@robota-sdk/product-design';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { LIMITS, type IThreadMatch } from '../../shared/contract';
import { phraseIndex } from '../../shared/thread-search';
import { addressOf, go } from '../app/address';
import { useDesk } from '../app/desk';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button, Dialog, Icon } from '../ui';
import './find.css';

type TResults = { rev: number; answer: 'busy' | 'failed' | IThreadMatch[] };

function Match({ text, query }: { text: string; query: string }) {
  const at = phraseIndex(text, query);
  if (at < 0) return <bdi>{text}</bdi>;
  const end = at + query.length;
  return <bdi>{text.slice(0, at)}<mark>{text.slice(at, end)}</mark>{text.slice(end)}</bdi>;
}

function Search({ close }: { close: () => void }) {
  const t = useWords(words).find;
  const locale = useLocale();
  const { call, rev, profile } = useDesk();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TResults>();
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), [rev]);

  // A change on another device can remove a message that this page has never loaded.
  const answer = results && results.rev !== rev ? 'changed' : results?.answer;
  const time = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: profile.zone,
  });
  async function find(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text || answer === 'busy') return;
    const controller = new AbortController();
    request.current = controller;
    setResults({ rev, answer: 'busy' });
    try {
      const { matches } = await call('POST /thread/search', { body: { text }, signal: controller.signal });
      if (!controller.signal.aborted) setResults({ rev, answer: matches });
    } catch {
      if (!controller.signal.aborted) setResults({ rev, answer: 'failed' });
    }
  }

  return (
    <Dialog title={t.title} onClose={close}>
      <form role="search" className="thread-find" onSubmit={(event) => void find(event)}>
        <input
          className="pd-input"
          type="search"
          data-first=""
          aria-label={t.label}
          placeholder={t.label}
          maxLength={LIMITS.threadSearchChars}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            close();
          }}
          onChange={(event) => {
            request.current?.abort();
            setResults(undefined);
            setQuery(event.target.value);
          }}
        />
        <Button type="submit" kind="main" disabled={!query.trim() || answer === 'busy'}>{t.submit}</Button>
        <Button kind="quiet" onClick={close}>{t.close}</Button>
      </form>
      {answer === 'failed' ? <p role="alert">{t.failed}</p> : (
        <p role="status" className="thread-find-status">
          {answer === undefined ? t.hint : typeof answer === 'string' ? t[answer] :
            answer.length === 0 ? t.empty :
            fill(answer.length === LIMITS.threadMatches ? t.limit : t.found, { count: answer.length })}
        </p>
      )}
      {Array.isArray(answer) && answer.length > 0 ? (
        <ol className="thread-matches">
          {answer.map(({ pos, who, text, at }) => (
            <li key={pos}>
              <button type="button" onClick={() => {
                close();
                go(`${addressOf('talk')}?at=${pos}`);
              }}>
                <span>{t[who]} · <time dateTime={at}>{time.format(new Date(at))}</time></span>
                <Match text={text} query={query.trim()} />
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </Dialog>
  );
}

export function FindInConversation() {
  const t = useWords(words).find;
  const [open, setOpen] = useState(false);
  const { person } = useDesk();
  return (
    <div className="thread-search">
      <Action
        className="find-trigger"
        variant="ghost"
        label={t.title}
        icon={<Icon name="search" />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="find-word">{t.submit}</span>
      </Action>
      {open ? <Search key={person} close={() => setOpen(false)} /> : null}
    </div>
  );
}
